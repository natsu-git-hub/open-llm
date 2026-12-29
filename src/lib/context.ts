import { ApiMessage, ContentPart, ModelInfo, splitThink } from './api';
import { Doc, Message, getDocs } from './db';
import { pageImageDataUrl } from './files';
import { FileAttachment, isFile, isImage, parseAttachments, toDataUrl } from './images';
import { approxTokens, ensureIndexed, retrieve } from './retrieval';
import { ToolStep, historyNote } from './tools';

/** Measured on DeepInfra vision models: one A4 page image costs ≈ 950–1,100 prompt tokens. */
export const IMAGE_PAGE_TOKENS = 1100;
/** Page images allowed inline across a chat before a pages-mode PDF switches to retrieval. */
const MAX_INLINE_PAGE_IMAGES = 20;
/** At most this many page images accompany retrieved excerpts. */
const MAX_EXCERPT_PAGE_IMAGES = 3;

const FALLBACK_CONTEXT = 32_768;

/**
 * Files go inline while all of a chat's files fit in 25% of the model's context, capped at 32K tokens
 * (the whole chat is re-sent every turn, so a big file would be paid for on every message).
 * Anything over that is searched instead (retrieval).
 */
export function budgets(model: ModelInfo | undefined) {
  const ctx = model?.contextLength ?? FALLBACK_CONTEXT;
  return {
    inline: Math.min(Math.floor(ctx * 0.25), 32_000),
    excerpts: Math.min(6_000, Math.floor(ctx * 0.1)),
  };
}

/** Which PDF pages are sent as images for this mode and model. */
function imagePages(a: FileAttachment, scanned: boolean[] | null, vision: boolean): number {
  if (!vision || a.unit !== 'page' || a.mode === 'text') return 0;
  if (a.mode === 'pages') return a.units;
  return scanned ? scanned.filter(Boolean).length : a.imagePages;
}

/** Estimated prompt tokens to include a file in full. */
export function fileTokens(a: FileAttachment, vision: boolean) {
  const imgs = imagePages(a, null, vision);
  if (a.mode === 'pages' && imgs) return imgs * IMAGE_PAGE_TOKENS;
  return Math.ceil(a.chars / 4) + imgs * IMAGE_PAGE_TOKENS + 20; // scanned pages carry ~no text
}

export type FilePlan = Map<string, 'inline' | 'retrieval'>;

/** Greedy: smallest files go inline first while they fit the budget; the rest use retrieval. */
export function planFiles(files: FileAttachment[], model: ModelInfo | undefined): FilePlan {
  const vision = !!model?.vision;
  const { inline } = budgets(model);
  const plan: FilePlan = new Map();
  let used = 0;
  let images = 0;
  const sorted = [...files].sort((a, b) => fileTokens(a, vision) - fileTokens(b, vision));
  for (const f of sorted) {
    const t = fileTokens(f, vision);
    const imgs = imagePages(f, null, vision);
    if (used + t <= inline && images + imgs <= MAX_INLINE_PAGE_IMAGES) {
      plan.set(f.docId, 'inline');
      used += t;
      images += imgs;
    } else {
      plan.set(f.docId, 'retrieval');
    }
  }
  return plan;
}

export function chatFiles(messages: Message[]) {
  const out: FileAttachment[] = [];
  for (const m of messages) for (const a of parseAttachments(m.attachments)) if (isFile(a)) out.push(a);
  return out;
}

const esc = (s: string) => s.replace(/"/g, "'");
const unitLabel = (a: FileAttachment, i: number) =>
  a.unit === 'page' ? `Page ${i}` : a.unit === 'sheet' ? `Sheet ${i}` : `Part ${i}`;

/** A file in full: text with page markers; scanned (or all, in pages mode) PDF pages as images. */
async function inlineParts(a: FileAttachment, doc: Doc, vision: boolean): Promise<ContentPart[]> {
  const parts: ContentPart[] = [];
  const head = `<file name="${esc(a.title)}"${a.unit === 'page' ? ` pages="${a.units}"` : ''}>`;
  const imgMode = (i: number) =>
    vision && a.unit === 'page' && a.mode !== 'text' && (a.mode === 'pages' || doc.scanned[i]);
  let buf = head;
  const flush = () => {
    if (buf) parts.push({ type: 'text', text: buf });
    buf = '';
  };
  const multi = doc.units.length > 1;
  for (let i = 0; i < doc.units.length; i++) {
    if (imgMode(i)) {
      buf += `\n--- ${unitLabel(a, i + 1)} (image) ---`;
      flush();
      try {
        parts.push({ type: 'image_url', image_url: { url: await pageImageDataUrl(a, i + 1) } });
      } catch {
        buf += `\n[${unitLabel(a, i + 1)}: could not render]`;
      }
      continue;
    }
    const text = doc.units[i].trim();
    const label = multi ? `\n--- ${unitLabel(a, i + 1)} ---\n` : '\n';
    if (text) buf += label + text;
    else if (doc.scanned[i]) buf += `${label}[image-only page; no text could be extracted${vision ? '' : ' and this model cannot see images'}]`;
  }
  buf += '\n</file>';
  flush();
  return parts;
}

function stubPart(a: FileAttachment, doc: Doc): ContentPart {
  const first = doc.units.find((t) => t.trim())?.trim().slice(0, 500) ?? '';
  const sheets = a.unit === 'sheet' ? `\nSheets: ${doc.units.map((u) => u.split('\n')[0].replace('## Sheet: ', '')).join(', ')}` : '';
  return {
    type: 'text',
    text:
      `<file name="${esc(a.title)}" ${a.unit}s="${a.units}" status="too large to include in full">\n` +
      `Relevant excerpts are retrieved for each question` +
      `; call search_documents to look up anything else.${sheets}\nBeginning of file:\n${first}\n</file>`,
  };
}

export type BuildResult = {
  messages: ApiMessage[];
  /** Present when excerpts were retrieved for the latest message. */
  retrieval: ToolStep | null;
  extraCost: number;
  retrievalDocs: Doc[];
};

type BuildOpts = {
  history: Message[];
  model: ModelInfo | undefined;
  conn: { baseUrl: string; apiKey: string };
  models: ModelInfo[];
  system: string | null;
  onStatus: (s: string) => void;
};

/**
 * History sent to the model: every finished, non-errored message, reasoning stripped.
 * Files inline or as stubs + retrieved excerpts; images only for vision models.
 */
export async function buildMessages({ history, model, conn, models, system, onStatus }: BuildOpts): Promise<BuildResult> {
  const vision = !!model?.vision;
  const files = chatFiles(history);
  const plan = planFiles(files, model);
  const docs = new Map((await getDocs(files.map((f) => f.docId))).map((d) => [d.id, d]));
  const out: ApiMessage[] = [];
  if (system) out.push({ role: 'system', content: system });

  const lastUser = [...history].reverse().find((m) => m.role === 'user');
  let retrievalStep: ToolStep | null = null;
  let extraCost = 0;
  let excerptParts: ContentPart[] = [];
  const retrievalDocs = files.filter((f) => plan.get(f.docId) === 'retrieval' && docs.has(f.docId)).map((f) => docs.get(f.docId)!);

  if (retrievalDocs.length && lastUser) {
    for (const d of retrievalDocs) extraCost += await ensureIndexed(d, conn, models, onStatus);
    onStatus('Searching your files…');
    const prev = [...history].reverse().filter((m) => m.role === 'user')[1];
    const query = lastUser.content.length < 40 && prev ? `${prev.content}\n${lastUser.content}` : lastUser.content || 'summary overview';
    const { excerpts } = budgets(model);
    const hits = await retrieve(retrievalDocs, query, excerpts, conn);
    const byId = new Map(files.map((f) => [f.docId, f]));
    // Hybrid: on vision models, the top-ranked PDF pages also go in as page images.
    const pageImgs: { a: FileAttachment; page: number }[] = [];
    if (vision) {
      for (const h of [...hits].sort((x, y) => y.score - x.score)) {
        const a = byId.get(h.chunk.doc_id)!;
        if (a.unit !== 'page' || a.mode === 'text') continue;
        if (pageImgs.some((p) => p.a.docId === a.docId && p.page === h.chunk.unit)) continue;
        if (pageImgs.length >= MAX_EXCERPT_PAGE_IMAGES) break;
        pageImgs.push({ a, page: h.chunk.unit });
      }
    }
    let text = `<excerpts note="Most relevant parts of the attached files for this question. Cite as [file, page].">`;
    for (const h of hits) {
      const a = byId.get(h.chunk.doc_id)!;
      text += `\n\n[${a.title} · ${a.unit === 'page' ? 'p.' : a.unit === 'sheet' ? 'sheet ' : 'part '}${h.chunk.unit}]\n${h.chunk.text}`;
    }
    text += '\n</excerpts>';
    excerptParts = [{ type: 'text', text }];
    for (const p of pageImgs) {
      try {
        excerptParts.push({ type: 'text', text: `[${p.a.title} · page ${p.page} as image]` });
        excerptParts.push({ type: 'image_url', image_url: { url: await pageImageDataUrl(p.a, p.page) } });
      } catch {
        /* text excerpt is still there */
      }
    }
    const pages = [...new Set(hits.map((h) => `${byId.get(h.chunk.doc_id)!.title} ${h.chunk.unit}`))];
    retrievalStep = {
      id: `retrieval-${Date.now()}`,
      name: 'search_documents',
      args: JSON.stringify({ query: query.slice(0, 200) }),
      status: 'done',
      auto: true,
      summary: `Searched files · ${hits.length} excerpt${hits.length === 1 ? '' : 's'}${pageImgs.length ? ` + ${pageImgs.length} page image${pageImgs.length === 1 ? '' : 's'}` : ''}`,
      detail: pages.slice(0, 12).join('\n'),
      result: '',
    };
  }

  const lastArtifactMsg = [...history].reverse().find((m) => m.role === 'assistant' && m.tools?.includes('"artifact"'));
  for (const m of history) {
    if (m.role === 'assistant') {
      if (m.error && !m.content && !m.tools) continue;
      const answer = splitThink(m.content).answer;
      const note = historyNote(m.tools, m === lastArtifactMsg);
      const text = note ? `${note}\n\n${answer}` : answer;
      if (text.trim()) out.push({ role: 'assistant', content: text });
      continue;
    }
    const atts = parseAttachments(m.attachments);
    const parts: ContentPart[] = [];
    for (const a of atts) {
      if (!isFile(a)) continue;
      const doc = docs.get(a.docId);
      if (!doc) {
        parts.push({ type: 'text', text: `[file ${a.title} is no longer on this device]` });
        continue;
      }
      if (plan.get(a.docId) === 'inline') parts.push(...(await inlineParts(a, doc, vision)));
      else parts.push(stubPart(a, doc));
    }
    const images = atts.filter(isImage);
    if (images.length && !vision) {
      parts.push({ type: 'text', text: `[${images.length} image${images.length > 1 ? 's' : ''} attached, not shown: this model can't read images]` });
    } else {
      for (const a of images) {
        try {
          parts.push({ type: 'image_url', image_url: { url: await toDataUrl(a) } });
        } catch {
          parts.push({ type: 'text', text: '[image missing on device]' });
        }
      }
    }
    if (m === lastUser) parts.push(...excerptParts);
    if (m.content.trim()) parts.push({ type: 'text', text: m.content });
    if (!parts.length) continue;
    const allText = parts.every((p) => p.type === 'text');
    out.push({
      role: 'user',
      content: allText ? parts.map((p) => (p as { text: string }).text).join('\n\n') : parts,
    });
  }
  return { messages: out, retrieval: retrievalStep, extraCost, retrievalDocs };
}

/** For the composer chip: how a file would be sent with the current model and the chat's other files. */
export function describeFile(a: FileAttachment, others: FileAttachment[], model: ModelInfo | undefined) {
  const plan = planFiles([...others, a], model);
  const t = fileTokens(a, !!model?.vision);
  return { tokens: t, route: plan.get(a.docId) ?? 'inline' };
}

export { approxTokens };
