import * as DocumentPicker from 'expo-document-picker';
import { File } from 'expo-file-system';
import { engine } from '../engine/Engine';
import { Doc, deleteDoc, insertDoc, newId } from './db';
import { FileAttachment, FileMode, attachmentFile, attachmentUri, deleteStoredFiles, pagesDir } from './images';

export const MAX_FILES = 6;
export const MAX_FILE_BYTES = 30 * 1024 * 1024;
/** A PDF page with less text than this is treated as a scan / picture page. */
export const SCANNED_PAGE_CHARS = 200;

const TEXT_EXT = new Set([
  'txt', 'md', 'markdown', 'csv', 'tsv', 'json', 'jsonl', 'xml', 'yaml', 'yml', 'toml', 'ini', 'log', 'rtf', 'tex',
  'js', 'jsx', 'ts', 'tsx', 'py', 'rb', 'go', 'rs', 'java', 'kt', 'swift', 'c', 'h', 'cpp', 'hpp', 'cs', 'php',
  'sql', 'sh', 'zsh', 'bash', 'css', 'scss', 'vue', 'svelte', 'dart', 'lua', 'r', 'm', 'scala', 'ex', 'exs', 'srt', 'vtt',
]);
const SHEET_EXT = new Set(['xlsx', 'xls', 'xlsm', 'ods']);

export function extOf(name: string) {
  const i = name.lastIndexOf('.');
  return i >= 0 ? name.slice(i + 1).toLowerCase() : '';
}

export function fileKind(ext: string): 'pdf' | 'sheet' | 'docx' | 'html' | 'text' | null {
  if (ext === 'pdf') return 'pdf';
  if (SHEET_EXT.has(ext)) return 'sheet';
  if (ext === 'docx') return 'docx';
  if (ext === 'html' || ext === 'htm') return 'html';
  if (TEXT_EXT.has(ext)) return 'text';
  return null;
}

function looksLikeText(sample: string) {
  if (!sample) return true;
  let bad = 0;
  for (let i = 0; i < Math.min(sample.length, 4000); i++) {
    const c = sample.charCodeAt(i);
    if (c === 0 || c === 0xfffd) bad++;
  }
  return bad < 4;
}

export type PickedResult = { files: FileAttachment[]; skipped: string[] };

/** Let the user pick documents, store them in the app's folder and parse them on the device. */
export async function pickDocuments(limit: number, onStatus?: (s: string) => void): Promise<PickedResult> {
  const res = await DocumentPicker.getDocumentAsync({ multiple: limit > 1, copyToCacheDirectory: true, type: '*/*' });
  if (res.canceled) return { files: [], skipped: [] };
  const files: FileAttachment[] = [];
  const skipped: string[] = [];
  for (const asset of res.assets.slice(0, limit)) {
    try {
      onStatus?.(`Reading ${asset.name}…`);
      files.push(await importFile(asset.uri, asset.name, asset.size ?? null));
    } catch (e: any) {
      skipped.push(`${asset.name}: ${e?.message ?? e}`);
    }
  }
  if (res.assets.length > limit) skipped.push(`Only ${limit} more file${limit === 1 ? '' : 's'} can be added to this message.`);
  return { files, skipped };
}

/** Copy a file into app storage, extract its text, and save the parsed doc (not yet tied to a chat). */
export async function importFile(uri: string, title: string, size: number | null): Promise<FileAttachment> {
  const src = new File(uri);
  const bytes = size ?? src.size ?? 0;
  if (bytes > MAX_FILE_BYTES) throw new Error(`too large (max ${MAX_FILE_BYTES / 1024 / 1024} MB)`);
  const ext = extOf(title);
  let kind = fileKind(ext);
  if (!kind) {
    const sample = (await src.text()).slice(0, 4000);
    if (!looksLikeText(sample)) throw new Error('this file type is not supported yet');
    kind = 'text';
  }
  const docId = newId();
  const name = `${docId}.${ext || 'txt'}`;
  src.copySync(attachmentFile(name));
  const stored = attachmentUri(name);

  try {
    let units: string[] = [];
    let unit: FileAttachment['unit'] = 'part';
    let scanned: boolean[] = [];
    if (kind === 'pdf') {
      const r = await engine.callWithFile<{ pages: string[] }>(name, stored, 'parsePdf', {}, { timeoutMs: 120_000 });
      units = r.pages;
      unit = 'page';
      scanned = units.map((t) => t.replace(/\s+/g, '').length < SCANNED_PAGE_CHARS);
    } else if (kind === 'sheet') {
      const sheets = await engine.callWithFile<{ name: string; csv: string }[]>(name, stored, 'parseXlsx', {}, { timeoutMs: 120_000 });
      units = sheets.map((s) => `## Sheet: ${s.name}\n${s.csv}`);
      unit = 'sheet';
    } else if (kind === 'docx') {
      units = [await engine.callWithFile<string>(name, stored, 'parseDocx', {}, { timeoutMs: 120_000 })];
    } else if (kind === 'html') {
      const html = await new File(stored).text();
      const r = await engine.call<{ title: string; text: string }>('extractHtml', { html, url: 'file:///' + title });
      units = [r.text];
    } else {
      units = [await new File(stored).text()];
    }
    if (kind !== 'pdf') scanned = units.map(() => false);
    // Release the copy held by the engine for formats we never need again (PDFs stay for page images).
    if (kind !== 'pdf') engine.forget(name);

    const chars = units.reduce((n, t) => n + t.length, 0);
    const imagePages = scanned.filter(Boolean).length;
    if (!chars && !imagePages) throw new Error('no readable text found');
    const doc: Doc = { id: docId, chat_id: null, title, ext, file: name, units, scanned, indexed: false };
    await insertDoc(doc);
    return {
      kind: 'file', name, docId, title, ext, size: bytes, units: units.length, unit, chars, imagePages,
      mode: 'auto' as FileMode,
    };
  } catch (e) {
    deleteStoredFiles([name]);
    throw e;
  }
}

/** Remove a picked file that was never sent. */
export async function discardFile(a: FileAttachment) {
  deleteStoredFiles([a.name]);
  await deleteDoc(a.docId);
  engine.forget(a.name);
}

/** JPEG data URL of a PDF page, rendered once on the device and cached next to the file. */
export async function pageImageDataUrl(a: { name: string }, page: number): Promise<string> {
  const dir = pagesDir(a.name);
  if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
  const f = new File(dir, `p${page}.jpg`);
  if (!f.exists) {
    const [r] = await engine.callWithFile<{ b64: string }[]>(a.name, attachmentUri(a.name), 'renderPdfPages', { pages: [page], maxSide: 1240 }, { timeoutMs: 60_000 });
    if (!r) throw new Error(`page ${page} not found`);
    f.create();
    f.writeSync(r.b64, { encoding: 'base64' });
    return `data:image/jpeg;base64,${r.b64}`;
  }
  return `data:image/jpeg;base64,${await f.base64()}`;
}

export function formatBytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
