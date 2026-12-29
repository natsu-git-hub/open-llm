import { ModelInfo, combinedPrice, complete, embed, estimateCost } from './api';
import { Chunk, Doc, loadChunks, saveChunks, updateDocUnits } from './db';
import { pageImageDataUrl } from './files';

export const EMBED_MODEL = 'Qwen/Qwen3-Embedding-0.6B';
const CHUNK_CHARS = 3200; // ≈ 800 tokens
const OVERLAP_CHARS = 400; // ≈ 100 tokens
const MAX_TRANSCRIBE_PAGES = 60;

type Conn = { baseUrl: string; apiKey: string };

export const approxTokens = (s: string) => Math.ceil(s.length / 4);

// ---------- chunking ----------

function splitText(text: string): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < text.length) {
    let end = Math.min(text.length, i + CHUNK_CHARS);
    if (end < text.length) {
      // Prefer to cut at a paragraph, then a line, then a sentence.
      const window = text.slice(i + CHUNK_CHARS * 0.6, end);
      const cut = Math.max(window.lastIndexOf('\n\n'), window.lastIndexOf('\n'), window.lastIndexOf('. '));
      if (cut > 0) end = i + Math.floor(CHUNK_CHARS * 0.6) + cut + 1;
    }
    const piece = text.slice(i, end).trim();
    if (piece) out.push(piece);
    if (end >= text.length) break;
    i = Math.max(end - OVERLAP_CHARS, i + 1);
  }
  return out;
}

/** Tables: split by rows and repeat the header line in every chunk so each one stands alone. */
function splitTable(text: string): string[] {
  const lines = text.split('\n');
  let title = '';
  if (lines[0]?.startsWith('## Sheet:')) title = lines.shift()! + '\n';
  const header = lines.shift() ?? '';
  const out: string[] = [];
  let cur: string[] = [];
  let size = 0;
  for (const line of lines) {
    if (size + line.length > CHUNK_CHARS && cur.length) {
      out.push(title + header + '\n' + cur.join('\n'));
      cur = [];
      size = 0;
    }
    cur.push(line);
    size += line.length + 1;
  }
  if (cur.length || !out.length) out.push(title + header + '\n' + cur.join('\n'));
  return out;
}

export function chunkDoc(doc: Doc) {
  const table = ['csv', 'tsv', 'xlsx', 'xls', 'xlsm', 'ods'].includes(doc.ext);
  const out: { unit: number; text: string }[] = [];
  doc.units.forEach((t, i) => {
    if (!t.trim()) return;
    for (const piece of table ? splitTable(t) : splitText(t)) out.push({ unit: i + 1, text: piece });
  });
  return out;
}

// ---------- scanned pages ----------

/** Cheapest model that can read images; prefers Gemma 3 12B (fast, ~270 tokens per page). */
export function transcriber(models: ModelInfo[]) {
  const pref = models.find((m) => m.id === 'google/gemma-3-12b-it');
  if (pref) return pref;
  return models
    .filter((m) => m.vision && combinedPrice(m) != null)
    .sort((a, b) => combinedPrice(a)! - combinedPrice(b)!)[0];
}

/**
 * Scanned pages have no text to search. Before indexing, read them once with a cheap vision model.
 * Returns the cost. Pages keep showing as images to vision models; the text is only for search.
 */
async function transcribeScanned(doc: Doc, conn: Conn, models: ModelInfo[], onStatus: (s: string) => void) {
  const pages = doc.scanned.map((s, i) => (s ? i + 1 : 0)).filter(Boolean).slice(0, MAX_TRANSCRIBE_PAGES);
  const model = transcriber(models);
  if (!pages.length || !model) return 0;
  let cost = 0;
  let done = 0;
  const units = [...doc.units];
  const queue = [...pages];
  const worker = async () => {
    while (queue.length) {
      const page = queue.shift()!;
      try {
        const url = await pageImageDataUrl({ name: doc.file }, page);
        const r = await complete(conn.baseUrl, conn.apiKey, model.id, [
          {
            role: 'user',
            content: [
              { type: 'text', text: 'Transcribe all text on this page. Use Markdown tables for tables and briefly describe charts or pictures in [brackets]. Output only the transcription.' },
              { type: 'image_url', image_url: { url } },
            ],
          },
        ], { maxTokens: 2500, effort: model.supportsEffort ? 'none' : null });
        units[page - 1] = r.text.trim() || units[page - 1];
        cost += estimateCost(model, r.usage);
      } catch {
        /* leave the page unsearchable */
      }
      onStatus(`Reading scanned pages of ${doc.title} (${++done}/${pages.length})…`);
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  doc.units = units;
  await updateDocUnits(doc.id, units);
  return cost;
}

// ---------- indexing ----------

let embeddingsAvailable: boolean | null = null;

/** Chunk + embed a document once. Falls back to keyword search if the provider has no embeddings. */
export async function ensureIndexed(doc: Doc, conn: Conn, models: ModelInfo[], onStatus: (s: string) => void) {
  if (doc.indexed) return 0;
  let cost = 0;
  if (doc.scanned.some(Boolean)) cost += await transcribeScanned(doc, conn, models, onStatus);
  onStatus(`Indexing ${doc.title}…`);
  const chunks = chunkDoc(doc);
  let vecs: (Float32Array | null)[] = chunks.map(() => null);
  if (embeddingsAvailable !== false && chunks.length) {
    try {
      const out: Float32Array[] = [];
      for (let i = 0; i < chunks.length; i += 64) {
        const r = await embed(conn.baseUrl, conn.apiKey, EMBED_MODEL, chunks.slice(i, i + 64).map((c) => c.text));
        out.push(...r.vectors);
        cost += (r.tokens * 0.01) / 1_000_000;
        if (chunks.length > 64) onStatus(`Indexing ${doc.title} (${Math.min(i + 64, chunks.length)}/${chunks.length})…`);
      }
      vecs = out.map(normalize);
      embeddingsAvailable = true;
    } catch {
      embeddingsAvailable = false;
    }
  }
  await saveChunks(doc.id, chunks.map((c, i) => ({ ...c, vec: vecs[i] ?? null })));
  doc.indexed = true;
  return cost;
}

function normalize(v: Float32Array) {
  let n = 0;
  for (let i = 0; i < v.length; i++) n += v[i] * v[i];
  n = Math.sqrt(n) || 1;
  for (let i = 0; i < v.length; i++) v[i] /= n;
  return v;
}

function dot(a: Float32Array, b: Float32Array) {
  let s = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) s += a[i] * b[i];
  return s;
}

const words = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? [];

/** BM25-style keyword scores in 0…1. Catches exact names, numbers and codes that embeddings blur. */
function keywordScores(query: string, chunks: Chunk[]) {
  const q = [...new Set(words(query))];
  if (!q.length) return chunks.map(() => 0);
  const docs = chunks.map((c) => words(c.text));
  const avg = docs.reduce((n, d) => n + d.length, 0) / Math.max(1, docs.length);
  const df = new Map<string, number>();
  for (const d of docs) for (const w of new Set(d)) df.set(w, (df.get(w) ?? 0) + 1);
  const raw = docs.map((d) => {
    const tf = new Map<string, number>();
    for (const w of d) tf.set(w, (tf.get(w) ?? 0) + 1);
    let s = 0;
    for (const w of q) {
      const f = tf.get(w);
      if (!f) continue;
      const idf = Math.log(1 + (docs.length - (df.get(w) ?? 0) + 0.5) / ((df.get(w) ?? 0) + 0.5));
      s += idf * ((f * 2.2) / (f + 1.2 * (0.25 + 0.75 * (d.length / avg))));
    }
    return s;
  });
  const max = Math.max(...raw, 1e-9);
  return raw.map((r) => r / max);
}

export type Hit = { chunk: Chunk; score: number };

/** Best chunks for `query` across `docs`, up to `budgetTokens`, in document order. */
export async function retrieve(docs: Doc[], query: string, budgetTokens: number, conn: Conn, maxChunks = 12): Promise<Hit[]> {
  const chunks = await loadChunks(docs.map((d) => d.id));
  if (!chunks.length) return [];
  const kw = keywordScores(query, chunks);
  let sem: number[] | null = null;
  if (chunks.some((c) => c.vec) && embeddingsAvailable !== false) {
    try {
      const { vectors } = await embed(conn.baseUrl, conn.apiKey, EMBED_MODEL, [query]);
      const q = normalize(vectors[0]);
      sem = chunks.map((c) => (c.vec ? dot(q, c.vec) : 0));
    } catch {
      sem = null;
    }
  }
  const scored = chunks.map((chunk, i) => ({ chunk, score: sem ? sem[i] + 0.15 * kw[i] : kw[i] }));
  scored.sort((a, b) => b.score - a.score);
  const picked: Hit[] = [];
  let used = 0;
  for (const h of scored) {
    if (picked.length >= maxChunks) break;
    const t = approxTokens(h.chunk.text);
    if (used + t > budgetTokens && picked.length) continue;
    picked.push(h);
    used += t;
  }
  const order = new Map(docs.map((d, i) => [d.id, i]));
  return picked.sort((a, b) => (order.get(a.chunk.doc_id)! - order.get(b.chunk.doc_id)!) || a.chunk.unit - b.chunk.unit || a.chunk.id - b.chunk.id);
}
