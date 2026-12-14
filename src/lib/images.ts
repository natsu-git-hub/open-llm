import { Directory, File, Paths } from 'expo-file-system';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';

/** An image stored on the device, referenced by file name from a message. */
export type Attachment = { name: string; width: number; height: number };

export const MAX_ATTACHMENTS = 4;
const MAX_SIDE = 1568; // long edge sent to the model; keeps requests small
const JPEG_QUALITY = 0.8;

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
async function store(uri: string, width: number, height: number): Promise<Attachment> {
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
  src.move(attachmentFile(name));
  return { name, width: saved.width, height: saved.height };
}

export type PickSource = 'camera' | 'library';

/** Returns stored attachments, or [] if the user cancelled. Throws with a readable message on permission denial. */
export async function pickImages(source: PickSource, limit: number): Promise<Attachment[]> {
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
  const out: Attachment[] = [];
  for (const a of result.assets.slice(0, limit)) out.push(await store(a.uri, a.width, a.height));
  return out;
}

export function deleteAttachments(list: Attachment[]) {
  for (const a of list) {
    try {
      const f = attachmentFile(a.name);
      if (f.exists) f.delete();
    } catch {
      /* already gone */
    }
  }
}

export function deleteAllAttachments() {
  const d = new Directory(Paths.document, 'attachments');
  if (d.exists) d.delete();
}

export async function toDataUrl(a: Attachment) {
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
