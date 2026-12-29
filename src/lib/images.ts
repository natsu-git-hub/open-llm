import { Directory, File, Paths } from 'expo-file-system';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';

/** An image stored on the device, referenced by file name from a message. */
export type ImageAttachment = { kind?: 'image'; name: string; width: number; height: number };

/** How a document is shown to the model. auto: text, with scanned PDF pages as images. */
export type FileMode = 'auto' | 'text' | 'pages';

/** A document (PDF, spreadsheet, text…) stored on the device; its parsed text lives in the `docs` table. */
export type FileAttachment = {
  kind: 'file';
  name: string; // stored file name in the attachments folder
  docId: string;
  title: string; // original file name
  ext: string;
  size: number; // bytes
  units: number; // pages, sheets or parts
  unit: 'page' | 'sheet' | 'part';
  chars: number; // extracted text length
  imagePages: number; // PDF pages with (almost) no text: scans, photos, slides
  mode: FileMode;
};

export type Attachment = ImageAttachment | FileAttachment;

export function isFile(a: Attachment): a is FileAttachment {
  return a.kind === 'file';
}
export function isImage(a: Attachment): a is ImageAttachment {
  return a.kind !== 'file';
}

export const MAX_ATTACHMENTS = 4;
const MAX_SIDE = 1568; // long edge sent to the model; keeps requests small
const JPEG_QUALITY = 0.8;

export function attachmentsDir() {
  return dir();
}

function dir() {
  const d = new Directory(Paths.document, 'attachments');
  if (!d.exists) d.create({ intermediates: true, idempotent: true });
  return d;
}

export function attachmentFile(name: string) {
  return new File(dir(), name);
}

export function attachmentUri(name: string) {
  return attachmentFile(name).uri;
}

/** Resize + JPEG-encode an image and keep it in the app's documents folder. */
async function store(uri: string, width: number, height: number): Promise<ImageAttachment> {
  const scale = Math.min(1, MAX_SIDE / Math.max(width || MAX_SIDE, height || MAX_SIDE));
  const ctx = ImageManipulator.manipulate(uri);
  if (scale < 1) {
    if (width >= height) ctx.resize({ width: Math.round(width * scale) });
    else ctx.resize({ height: Math.round(height * scale) });
  }
  const image = await ctx.renderAsync();
  const saved = await image.saveAsync({ format: SaveFormat.JPEG, compress: JPEG_QUALITY });
  const name = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}.jpg`;
  const src = new File(saved.uri);
  src.moveSync(attachmentFile(name));
  return { name, width: saved.width, height: saved.height };
}

export type PickSource = 'camera' | 'library';

/** Returns stored attachments, or [] if the user cancelled. Throws with a readable message on permission denial. */
export async function pickImages(source: PickSource, limit: number): Promise<ImageAttachment[]> {
  if (limit <= 0) return [];
  let result: ImagePicker.ImagePickerResult;
  if (source === 'camera') {
    const perm = await ImagePicker.requestCameraPermissionsAsync();
    if (!perm.granted) throw new Error('Camera access is off. Turn it on in Settings › Open LLM.');
    result = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 1 });
  } else {
    result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsMultipleSelection: limit > 1,
      selectionLimit: limit,
      quality: 1,
    });
  }
  if (result.canceled) return [];
  const out: ImageAttachment[] = [];
  for (const a of result.assets.slice(0, limit)) out.push(await store(a.uri, a.width, a.height));
  return out;
}

/** Folder holding rendered page images for a stored PDF. */
export function pagesDir(name: string) {
  return new Directory(dir(), `${name}.pages`);
}

export function deleteStoredFiles(names: string[]) {
  for (const name of names) {
    try {
      const f = attachmentFile(name);
      if (f.exists) f.delete();
      const d = pagesDir(name);
      if (d.exists) d.delete();
    } catch {
      /* already gone */
    }
  }
}

export function deleteAttachments(list: Attachment[]) {
  deleteStoredFiles(list.map((a) => a.name));
}

/** Save base64 data as a new file in the attachments folder; returns its stored name. */
export function saveBase64(b64: string, ext: string) {
  const name = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}.${ext}`;
  const f = attachmentFile(name);
  f.create();
  f.writeSync(b64, { encoding: 'base64' });
  return name;
}

export function saveText(text: string, ext: string) {
  const name = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}.${ext}`;
  const f = attachmentFile(name);
  f.create();
  f.writeSync(text);
  return name;
}

export function deleteAllAttachments() {
  const d = new Directory(Paths.document, 'attachments');
  if (d.exists) d.delete();
}

export async function toDataUrl(a: ImageAttachment) {
  const b64 = await attachmentFile(a.name).base64();
  return `data:image/jpeg;base64,${b64}`;
}

export function parseAttachments(json: string | null | undefined): Attachment[] {
  if (!json) return [];
  try {
    const v = JSON.parse(json);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}
