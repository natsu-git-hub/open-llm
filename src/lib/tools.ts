import { fetch } from 'expo/fetch';
import { File, Paths } from 'expo-file-system';
import * as Print from 'expo-print';
import { marked } from 'marked';
import { engine } from '../engine/Engine';
import type { ToolDef } from './api';
import type { Doc } from './db';
import { FileAttachment, attachmentFile, attachmentUri, saveBase64, saveText } from './images';
import { approxTokens, retrieve } from './retrieval';

// ---------- types ----------

export type ToolOutput =
  | { type: 'image'; name: string; width: number; height: number; title?: string }
  | { type: 'artifact'; name: string; title: string; format: 'html' | 'svg' | 'mermaid' }
  | { type: 'file'; name: string; title: string; mime: string; size: number };

export type ToolStep = {
  id: string;
  name: string;
  args: string; // JSON
  status: 'running' | 'done' | 'error';
  summary: string; // one line for the chip
  detail?: string; // shown when the chip is expanded
  result: string; // what the model saw (truncated when stored)
  outputs?: ToolOutput[];
  auto?: boolean; // done by the app, not requested by the model (file retrieval)
};

export type ToolContext = {
  chatId: string;
  conn: { baseUrl: string; apiKey: string };
  tavilyKey: string;
  jinaFallback: boolean;
  files: FileAttachment[]; // every file in the chat (for Python's /data)
  retrievalDocs: Doc[];
  onProgress: (text: string) => void;
};

export type ToolResult = { result: string; summary: string; detail?: string; outputs?: ToolOutput[]; error?: boolean };

const MAX_RESULT_CHARS = 40_000; // ≈ 10K tokens per tool result
const STORED_RESULT_CHARS = 4_000;

// ---------- definitions ----------

export function toolDefs(opts: { search: boolean; documents: boolean }): ToolDef[] {
  const defs: ToolDef[] = [];
  if (opts.search) {
    defs.push({
      type: 'function',
      function: {
        name: 'web_search',
        description: 'Search the web for current information, news, facts, prices, docs. Returns titles, URLs and snippets. Follow up with web_fetch to read a page in full.',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', description: 'Search query' },
            max_results: { type: 'integer', description: 'Number of results, 1-10 (default 5)' },
          },
          required: ['query'],
        },
      },
    });
  }
  defs.push(
    {
      type: 'function',
      function: {
        name: 'web_fetch',
        description: 'Read a web page or online PDF by URL and return its main text (as Markdown).',
        parameters: { type: 'object', properties: { url: { type: 'string', description: 'Full http(s) URL' } }, required: ['url'] },
      },
    },
    {
      type: 'function',
      function: {
        name: 'run_python',
        description:
          'Run Python 3 (Pyodide, in a sandbox on the user\'s device) for calculations, data analysis and charts. numpy, pandas, matplotlib, scipy and more are available; no network. ' +
          'Attached files are at /data/<file name>. Variables persist between calls in this chat. ' +
          'matplotlib figures are shown to the user automatically (do not call plt.savefig for display). ' +
          'Write files to /output/ to hand them to the user as downloads. Print results you need to see.',
        parameters: { type: 'object', properties: { code: { type: 'string', description: 'Python code' } }, required: ['code'] },
      },
    },
    {
      type: 'function',
      function: {
        name: 'create_artifact',
        description:
          'Show the user a rendered artifact: a self-contained HTML page (apps, interactive charts, games, styled documents; may load libraries from cdn.jsdelivr.net), an SVG image, or a Mermaid diagram. ' +
          'Prefer this over pasting long HTML/SVG in the reply.',
        parameters: {
          type: 'object',
          properties: {
            title: { type: 'string', description: 'Short title' },
            type: { type: 'string', enum: ['html', 'svg', 'mermaid'] },
            content: { type: 'string', description: 'Complete HTML document, SVG markup, or Mermaid source' },
          },
          required: ['title', 'type', 'content'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'create_file',
        description:
          'Create a downloadable file for the user. pdf: content is HTML (or Markdown) rendered to PDF. xlsx: content is CSV (or pass sheets). csv/md/txt/json/html: content is written as-is.',
        parameters: {
          type: 'object',
          properties: {
            filename: { type: 'string', description: 'File name with extension, e.g. report.pdf' },
            format: { type: 'string', enum: ['pdf', 'xlsx', 'csv', 'md', 'txt', 'json', 'html'] },
            content: { type: 'string', description: 'File content (see description)' },
            sheets: {
              type: 'array',
              description: 'xlsx only: several sheets',
              items: { type: 'object', properties: { name: { type: 'string' }, csv: { type: 'string' } }, required: ['name', 'csv'] },
            },
          },
          required: ['filename', 'format'],
        },
      },
    },
  );
  if (opts.documents) {
    defs.push({
      type: 'function',
      function: {
        name: 'search_documents',
        description: 'Search the large attached files for passages relevant to a query. Use when the provided excerpts do not cover what you need.',
        parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
      },
    });
  }
  return defs;
}

export function systemPrompt(tools: ToolDef[]) {
  const today = new Date().toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
  const names = new Set(tools.map((t) => t.function.name));
  const lines = [`You are a helpful assistant in Open LLM, a private chat app. Today is ${today}.`];
  if (tools.length) {
    lines.push('Use the tools when they genuinely help; answer directly when they don\'t.');
    if (names.has('web_search')) lines.push('For recent events or facts you are unsure about, search the web. Cite each source right after the claim it supports as a Markdown link whose text is just the site name, for example [reuters.com](https://www.reuters.com/...). Do not add a separate sources list or bare URLs.');
    lines.push('Use run_python for exact calculations and data analysis; use create_artifact for visual output (HTML, SVG, diagrams) and create_file for downloadable documents. After a tool shows something to the user, refer to it briefly instead of repeating it.');
  }
  return lines.join(' ');
}

// ---------- helpers ----------

function parseArgs(json: string): Record<string, any> {
  try {
    const v = JSON.parse(json || '{}');
    return v && typeof v === 'object' ? v : {};
  } catch {
    // Some models wrap arguments in code fences or add trailing text.
    const m = /\{[\s\S]*\}/.exec(json);
    if (m) {
      try {
        return JSON.parse(m[0]);
      } catch {
        /* fall through */
      }
    }
    throw new Error('Arguments were not valid JSON');
  }
}

function clip(s: string, max = MAX_RESULT_CHARS) {
  return s.length > max ? `${s.slice(0, max)}\n\n[truncated: ${s.length - max} more characters]` : s;
}

function hostOf(url: string) {
  try {
    return new URL(url).host.replace(/^www\./, '');
  } catch {
    return url;
  }
}

/** Short label for a running/finished step, before the result is known. */
export function stepLabel(name: string, argsJson: string) {
  let a: Record<string, any> = {};
  try {
    a = JSON.parse(argsJson || '{}');
  } catch {
    /* partial */
  }
  switch (name) {
    case 'web_search':
      return `Searching “${a.query ?? '…'}”`;
    case 'web_fetch':
      return `Reading ${a.url ? hostOf(a.url) : 'page'}`;
    case 'run_python':
      return 'Running Python';
    case 'create_artifact':
      return `Creating ${a.title ?? 'artifact'}`;
    case 'create_file':
      return `Creating ${a.filename ?? 'file'}`;
    case 'search_documents':
      return `Searching files for “${a.query ?? '…'}”`;
    default:
      return name;
  }
}

// ---------- tools ----------

async function webSearch(a: Record<string, any>, ctx: ToolContext): Promise<ToolResult> {
  const query = String(a.query ?? '').trim();
  if (!query) throw new Error('query is required');
  if (!ctx.tavilyKey) {
    return {
      result: 'Web search is not set up (no search API key in Settings). Tell the user they can add a free Tavily key in Settings › Tools, and answer from your own knowledge meanwhile.',
      summary: 'Web search not set up',
      error: true,
    };
  }
  const n = Math.max(1, Math.min(10, Number(a.max_results) || 5));
  const res = await fetch('https://api.tavily.com/search', {
    method: 'POST',
    headers: { Authorization: `Bearer ${ctx.tavilyKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, max_results: n, search_depth: 'basic', include_answer: false }),
  });
  if (!res.ok) {
    const t = await res.text().catch(() => '');
    throw new Error(`Search failed (HTTP ${res.status}) ${t.slice(0, 200)}`);
  }
  const json = await res.json();
  const results: { title: string; url: string; content: string; published_date?: string }[] = json.results ?? [];
  const text = results
    .map((r, i) => `${i + 1}. ${r.title}\n   ${r.url}${r.published_date ? ` (${r.published_date})` : ''}\n   ${String(r.content ?? '').replace(/\s+/g, ' ').slice(0, 700)}`)
    .join('\n\n');
  return {
    result: text || 'No results.',
    summary: `Searched “${query}” · ${results.length} result${results.length === 1 ? '' : 's'}`,
    detail: results.map((r) => `${r.title}\n${r.url}`).join('\n\n'),
  };
}

const UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1';

async function webFetch(a: Record<string, any>, ctx: ToolContext): Promise<ToolResult> {
  let url = String(a.url ?? '').trim();
  if (!/^https?:\/\//i.test(url)) url = `https://${url}`;
  const host = hostOf(url);
  let title = '';
  let text = '';
  let note = '';
  try {
    ctx.onProgress(`Reading ${host}…`);
    const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml,application/pdf,text/plain,*/*' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const type = (res.headers.get('content-type') ?? '').toLowerCase();
    if (type.includes('pdf') || /\.pdf($|\?)/i.test(url)) {
      const bytes = new Uint8Array(await res.arrayBuffer());
      const tmp = new File(Paths.cache, `fetch-${Date.now()}.pdf`);
      tmp.create();
      tmp.writeSync(bytes);
      const key = `fetch-${Date.now()}`;
      try {
        const r = await engine.callWithFile<{ pages: string[]; title: string | null }>(key, tmp.uri, 'parsePdf', {}, { timeoutMs: 90_000 });
        title = r.title ?? '';
        text = r.pages.map((p, i) => `--- Page ${i + 1} ---\n${p}`).join('\n\n');
      } finally {
        engine.forget(key);
        tmp.delete();
      }
    } else if (type.includes('html') || type.includes('xml') || !type) {
      const html = await res.text();
      const r = await engine.call<{ title: string; text: string }>('extractHtml', { html: html.slice(0, 3_000_000), url });
      title = r.title;
      text = r.text;
    } else if (type.startsWith('text/') || type.includes('json')) {
      text = await res.text();
    } else {
      throw new Error(`unsupported content type ${type}`);
    }
  } catch (e: any) {
    note = String(e?.message ?? e);
  }
  // Pages that need JavaScript come back nearly empty: optionally ask Jina Reader to render them.
  if (text.trim().length < 300 && ctx.jinaFallback) {
    try {
      ctx.onProgress(`Rendering ${host} with Jina Reader…`);
      const r = await fetch(`https://r.jina.ai/${url}`, { headers: { Accept: 'text/plain' } });
      if (r.ok) {
        text = await r.text();
        note = '';
      }
    } catch {
      /* keep what we have */
    }
  }
  if (!text.trim()) {
    return {
      result: `Could not read ${url}${note ? `: ${note}` : ''}. The page may block apps or need JavaScript.`,
      summary: `Could not read ${host}`,
      error: true,
    };
  }
  const result = clip(`${title ? `# ${title}\n` : ''}URL: ${url}\n\n${text}`);
  return {
    result,
    summary: `Read ${host} · ~${Math.round(approxTokens(result) / 100) / 10}K tokens${text.length > MAX_RESULT_CHARS ? ' (trimmed)' : ''}`,
    detail: `${title ? `${title}\n` : ''}${url}`,
  };
}

async function runPython(a: Record<string, any>, ctx: ToolContext): Promise<ToolResult> {
  const code = String(a.code ?? '');
  if (!code.trim()) throw new Error('code is required');
  const files = ctx.files.map((f) => ({ path: `/data/${f.title.replace(/\//g, '_')}`, key: f.name }));
  for (const f of ctx.files) await engine.putFile(f.name, attachmentUri(f.name));
  const r = await engine.call<{
    stdout: string; stderr: string; result: string | null; error: string | null;
    images: string[]; files: { name: string; b64: string }[];
  }>('runPython', { session: ctx.chatId, code, files }, { timeoutMs: 180_000, onProgress: ctx.onProgress });

  const outputs: ToolOutput[] = [];
  r.images.forEach((b64, i) => {
    const name = saveBase64(b64, 'png');
    outputs.push({ type: 'image', name, width: 0, height: 0, title: `Chart ${i + 1}` });
  });
  for (const f of r.files) {
    const ext = f.name.split('.').pop()?.toLowerCase() ?? 'bin';
    const name = saveBase64(f.b64, ext);
    outputs.push({ type: 'file', name, title: f.name, mime: mimeFor(ext), size: Math.floor((f.b64.length * 3) / 4) });
  }
  const parts: string[] = [];
  if (r.stdout) parts.push(`stdout:\n${clip(r.stdout, 12_000)}`);
  if (r.result && !/^<.*object at 0x/.test(r.result) && !/^(Axes|Figure)\(/.test(r.result)) parts.push(`result: ${clip(r.result, 4_000)}`);
  if (r.stderr) parts.push(`stderr:\n${clip(r.stderr, 4_000)}`);
  if (r.error) parts.push(`error:\n${clip(r.error, 6_000)}`);
  if (r.images.length) parts.push(`${r.images.length} figure${r.images.length > 1 ? 's' : ''} shown to the user.`);
  if (r.files.length) parts.push(`Files given to the user: ${r.files.map((f) => f.name).join(', ')}`);
  if (!parts.length) parts.push('(no output)');
  return {
    result: parts.join('\n\n'),
    summary: r.error ? 'Python error' : `Ran Python${r.images.length ? ` · ${r.images.length} chart${r.images.length > 1 ? 's' : ''}` : ''}${r.files.length ? ` · ${r.files.length} file${r.files.length > 1 ? 's' : ''}` : ''}`,
    detail: `${code}${r.stdout || r.error ? `\n\n— output —\n${(r.stdout + (r.error ? `\n${r.error}` : '')).slice(0, 3000)}` : ''}`,
    outputs,
    error: !!r.error,
  };
}

function createArtifact(a: Record<string, any>): ToolResult {
  const format = (['html', 'svg', 'mermaid'].includes(a.type) ? a.type : 'html') as 'html' | 'svg' | 'mermaid';
  const content = String(a.content ?? '');
  if (!content.trim()) throw new Error('content is required');
  const title = String(a.title ?? 'Artifact').slice(0, 80);
  const name = saveText(content, format === 'mermaid' ? 'mmd' : format);
  return {
    result: `Artifact "${title}" (${format}) is shown to the user as a card they can open full screen.`,
    summary: `Created ${title}`,
    outputs: [{ type: 'artifact', name, title, format }],
  };
}

export function mimeFor(ext: string) {
  return (
    {
      pdf: 'application/pdf', csv: 'text/csv', md: 'text/markdown', txt: 'text/plain', json: 'application/json',
      html: 'text/html', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
      xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    } as Record<string, string>
  )[ext] ?? 'application/octet-stream';
}

const PDF_CSS = `body{font-family:-apple-system,Helvetica,Arial,sans-serif;font-size:12pt;line-height:1.5;color:#18181b;margin:36px}
h1,h2,h3{line-height:1.25}table{border-collapse:collapse;width:100%}td,th{border:1px solid #ccc;padding:6px 8px;text-align:left}
code,pre{font-family:Menlo,monospace;font-size:10pt;background:#f4f4f5}pre{padding:10px;border-radius:6px;white-space:pre-wrap}`;

async function createFile(a: Record<string, any>): Promise<ToolResult> {
  const format = String(a.format ?? '').toLowerCase();
  let filename = String(a.filename ?? `file.${format}`).replace(/[/\\]/g, '_');
  if (!filename.toLowerCase().endsWith(`.${format}`)) filename += `.${format}`;
  const content = String(a.content ?? '');
  let name: string;
  if (format === 'pdf') {
    const html = /<\s*(html|body|div|p|h1|table)\b/i.test(content)
      ? content.includes('<html') ? content : `<html><head><meta charset="utf-8"><style>${PDF_CSS}</style></head><body>${content}</body></html>`
      : `<html><head><meta charset="utf-8"><style>${PDF_CSS}</style></head><body>${await marked.parse(content)}</body></html>`;
    const { uri } = await Print.printToFileAsync({ html });
    name = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}.pdf`;
    const src = new File(uri);
    src.copySync(attachmentFile(name));
    src.delete();
  } else if (format === 'xlsx') {
    const sheets: { name: string; csv: string }[] = Array.isArray(a.sheets) && a.sheets.length ? a.sheets : [{ name: 'Sheet1', csv: content }];
    const b64 = await engine.call<string>('makeXlsx', { sheets });
    name = saveBase64(b64, 'xlsx');
  } else if (['csv', 'md', 'txt', 'json', 'html'].includes(format)) {
    if (!content) throw new Error('content is required');
    name = saveText(content, format);
  } else {
    throw new Error(`unsupported format ${format}`);
  }
  const size = attachmentFile(name).size ?? 0;
  return {
    result: `File ${filename} was created and given to the user as a download.`,
    summary: `Created ${filename}`,
    outputs: [{ type: 'file', name, title: filename, mime: mimeFor(format), size }],
  };
}

async function searchDocuments(a: Record<string, any>, ctx: ToolContext): Promise<ToolResult> {
  const query = String(a.query ?? '').trim();
  if (!query) throw new Error('query is required');
  if (!ctx.retrievalDocs.length) return { result: 'All attached files are already included in full above.', summary: 'Files already included' };
  const hits = await retrieve(ctx.retrievalDocs, query, 3000, ctx.conn, 8);
  const titles = new Map(ctx.retrievalDocs.map((d) => [d.id, d.title]));
  const text = hits.map((h) => `[${titles.get(h.chunk.doc_id)} · ${h.chunk.unit}]\n${h.chunk.text}`).join('\n\n');
  return { result: text || 'No matching passages.', summary: `Searched files for “${query}” · ${hits.length} excerpts` };
}

/** Run one tool call. Never throws: errors become a result the model can react to. */
export async function runTool(name: string, argsJson: string, ctx: ToolContext): Promise<ToolResult> {
  try {
    const a = parseArgs(argsJson);
    switch (name) {
      case 'web_search':
        return await webSearch(a, ctx);
      case 'web_fetch':
        return await webFetch(a, ctx);
      case 'run_python':
        return await runPython(a, ctx);
      case 'create_artifact':
        return createArtifact(a);
      case 'create_file':
        return await createFile(a);
      case 'search_documents':
        return await searchDocuments(a, ctx);
      default:
        return { result: `Unknown tool ${name}.`, summary: `Unknown tool ${name}`, error: true };
    }
  } catch (e: any) {
    const msg = String(e?.message ?? e);
    return { result: `Error: ${msg}`, summary: `${stepLabel(name, argsJson)} failed`, detail: msg, error: true };
  }
}

/** Step as stored on the message (result trimmed to keep the database small). */
export function storedStep(s: ToolStep): ToolStep {
  let args = s.args;
  // Artifact / file contents are already saved as files; keep only the small fields.
  if ((s.name === 'create_artifact' || s.name === 'create_file') && args.length > 600) {
    try {
      const a = JSON.parse(args);
      args = JSON.stringify({ ...a, content: a.content ? `[${String(a.content).length} characters, saved as a file]` : undefined, sheets: undefined });
    } catch {
      args = args.slice(0, 600);
    }
  }
  return { ...s, args, result: s.result.length > STORED_RESULT_CHARS ? `${s.result.slice(0, STORED_RESULT_CHARS)}…` : s.result };
}

export function parseSteps(json: string | null | undefined): ToolStep[] {
  if (!json) return [];
  try {
    const v = JSON.parse(json);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

/**
 * Earlier turns' tool use, flattened into text for the history (works with any model, even with tools off).
 * Keeps enough of each result for follow-up questions without re-sending whole pages.
 */
export function historyNote(json: string | null | undefined, withArtifactSource = false) {
  const steps = parseSteps(json).filter((s) => !s.auto);
  if (!steps.length) return '';
  return steps
    .map((s) => {
      let args = s.args;
      const art = s.outputs?.find((o): o is Extract<ToolOutput, { type: 'artifact' }> => o.type === 'artifact');
      if (art && withArtifactSource) {
        // The latest artifact's full source, so "change the colours" style follow-ups can edit it.
        try {
          const src = new File(attachmentFile(art.name)).textSync();
          return `[tool create_artifact title="${art.title}" type=${art.format}\n${src.slice(0, 40_000)}\n→ shown to the user]`;
        } catch {
          /* file gone: fall through */
        }
      }
      if (s.name === 'run_python') {
        try {
          args = `code:\n${JSON.parse(s.args).code}`;
        } catch {
          /* keep raw */
        }
      }
      return `[tool ${s.name} ${args.slice(0, 1500)}\n→ ${s.result.slice(0, 1200)}]`;
    })
    .join('\n');
}
