import * as SQLite from 'expo-sqlite';
import { deleteAllAttachments, deleteAttachments, deleteStoredFiles, parseAttachments } from './images';

export type Role = 'user' | 'assistant';

export type Chat = {
  id: string;
  title: string;
  model: string;
  created_at: number;
  updated_at: number;
  cost: number;
  last_context_tokens: number;
  total_in: number;
  total_out: number;
};

export type Message = {
  id: string;
  chat_id: string;
  role: Role;
  content: string;
  reasoning: string | null;
  model: string | null;
  created_at: number;
  prompt_tokens: number | null;
  completion_tokens: number | null;
  cost: number | null;
  error: string | null;
  attachments: string | null; // JSON Attachment[]
  tools: string | null; // JSON ToolStep[] (assistant messages)
};

/** Parsed text of an attached document. `units` = pages / sheets / parts. */
export type Doc = {
  id: string;
  chat_id: string | null;
  title: string;
  ext: string;
  file: string;
  units: string[];
  scanned: boolean[]; // PDF pages with no usable text
  indexed: boolean;
};

let dbPromise: Promise<SQLite.SQLiteDatabase> | null = null;

export function getDb() {
  if (!dbPromise) {
    dbPromise = (async () => {
      const db = await SQLite.openDatabaseAsync('openllm.db');
      await db.execAsync(`
        PRAGMA journal_mode = WAL;
        PRAGMA foreign_keys = ON;
        CREATE TABLE IF NOT EXISTS chats (
          id TEXT PRIMARY KEY NOT NULL,
          title TEXT NOT NULL,
          model TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          cost REAL NOT NULL DEFAULT 0,
          last_context_tokens INTEGER NOT NULL DEFAULT 0,
          total_in INTEGER NOT NULL DEFAULT 0,
          total_out INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS messages (
          id TEXT PRIMARY KEY NOT NULL,
          chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
          role TEXT NOT NULL,
          content TEXT NOT NULL,
          reasoning TEXT,
          model TEXT,
          created_at INTEGER NOT NULL,
          prompt_tokens INTEGER,
          completion_tokens INTEGER,
          cost REAL,
          error TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_messages_chat ON messages(chat_id, created_at);
        CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS docs (
          id TEXT PRIMARY KEY NOT NULL,
          chat_id TEXT REFERENCES chats(id) ON DELETE CASCADE,
          title TEXT NOT NULL,
          ext TEXT NOT NULL,
          file TEXT NOT NULL,
          units TEXT NOT NULL,
          scanned TEXT NOT NULL,
          indexed INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_docs_chat ON docs(chat_id);
        CREATE TABLE IF NOT EXISTS chunks (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          doc_id TEXT NOT NULL REFERENCES docs(id) ON DELETE CASCADE,
          unit INTEGER NOT NULL,
          text TEXT NOT NULL,
          vec BLOB
        );
        CREATE INDEX IF NOT EXISTS idx_chunks_doc ON chunks(doc_id);
      `);
      // migrations
      const cols = await db.getAllAsync<{ name: string }>('PRAGMA table_info(messages)');
      if (!cols.some((c) => c.name === 'attachments')) {
        await db.execAsync('ALTER TABLE messages ADD COLUMN attachments TEXT');
      }
      if (!cols.some((c) => c.name === 'tools')) {
        await db.execAsync('ALTER TABLE messages ADD COLUMN tools TEXT');
      }
      // Documents picked but never sent (app closed mid-compose): drop them and their files.
      const orphans = await db.getAllAsync<{ file: string }>('SELECT file FROM docs WHERE chat_id IS NULL AND created_at < ?', Date.now() - 6 * 3600_000);
      if (orphans.length) {
        deleteStoredFiles(orphans.map((o) => o.file));
        await db.runAsync('DELETE FROM docs WHERE chat_id IS NULL AND created_at < ?', Date.now() - 6 * 3600_000);
      }
      return db;
    })();
  }
  return dbPromise;
}

export function newId() {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

// ---------- key/value ----------
export async function kvGet<T>(key: string, fallback: T): Promise<T> {
  const db = await getDb();
  const row = await db.getFirstAsync<{ value: string }>('SELECT value FROM kv WHERE key = ?', key);
  if (!row) return fallback;
  try {
    return JSON.parse(row.value) as T;
  } catch {
    return fallback;
  }
}

export async function kvSet(key: string, value: unknown) {
  const db = await getDb();
  await db.runAsync(
    'INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    key,
    JSON.stringify(value),
  );
}

// ---------- chats ----------
export async function listChats(): Promise<Chat[]> {
  const db = await getDb();
  return db.getAllAsync<Chat>('SELECT * FROM chats ORDER BY updated_at DESC');
}

export async function getChat(id: string): Promise<Chat | null> {
  const db = await getDb();
  return db.getFirstAsync<Chat>('SELECT * FROM chats WHERE id = ?', id);
}

export async function createChat(title: string, model: string): Promise<Chat> {
  const db = await getDb();
  const now = Date.now();
  const chat: Chat = {
    id: newId(), title, model, created_at: now, updated_at: now,
    cost: 0, last_context_tokens: 0, total_in: 0, total_out: 0,
  };
  await db.runAsync(
    'INSERT INTO chats (id, title, model, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
    chat.id, chat.title, chat.model, now, now,
  );
  return chat;
}

export async function setChatModel(id: string, model: string) {
  const db = await getDb();
  await db.runAsync('UPDATE chats SET model = ? WHERE id = ?', model, id);
}

export async function deleteChat(id: string) {
  const db = await getDb();
  const rows = await db.getAllAsync<{ attachments: string }>(
    'SELECT attachments FROM messages WHERE chat_id = ? AND attachments IS NOT NULL',
    id,
  );
  for (const r of rows) deleteAttachments(parseAttachments(r.attachments));
  const toolRows = await db.getAllAsync<{ tools: string }>(
    'SELECT tools FROM messages WHERE chat_id = ? AND tools IS NOT NULL',
    id,
  );
  for (const r of toolRows) deleteStoredFiles(toolOutputFiles(r.tools));
  await db.runAsync('DELETE FROM docs WHERE chat_id = ?', id);
  await db.runAsync('DELETE FROM messages WHERE chat_id = ?', id);
  await db.runAsync('DELETE FROM chats WHERE id = ?', id);
}

export async function deleteAllChats() {
  const db = await getDb();
  await db.execAsync('DELETE FROM chunks; DELETE FROM docs; DELETE FROM messages; DELETE FROM chats;');
  deleteAllAttachments();
}

// ---------- messages ----------
export async function listMessages(chatId: string): Promise<Message[]> {
  const db = await getDb();
  return db.getAllAsync<Message>(
    'SELECT * FROM messages WHERE chat_id = ? ORDER BY created_at ASC, rowid ASC',
    chatId,
  );
}

export async function insertMessage(m: Message) {
  const db = await getDb();
  await db.runAsync(
    `INSERT INTO messages (id, chat_id, role, content, reasoning, model, created_at, prompt_tokens, completion_tokens, cost, error, attachments, tools)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    m.id, m.chat_id, m.role, m.content, m.reasoning, m.model, m.created_at,
    m.prompt_tokens, m.completion_tokens, m.cost, m.error, m.attachments, m.tools,
  );
  await db.runAsync('UPDATE chats SET updated_at = ? WHERE id = ?', Date.now(), m.chat_id);
}

/** `contextTokens`: size of the last request + reply (what the context meter shows). */
export async function finishAssistantMessage(m: Message, contextTokens?: number) {
  const db = await getDb();
  await db.runAsync(
    `UPDATE messages SET content = ?, reasoning = ?, prompt_tokens = ?, completion_tokens = ?, cost = ?, error = ?, tools = ? WHERE id = ?`,
    m.content, m.reasoning, m.prompt_tokens, m.completion_tokens, m.cost, m.error, m.tools, m.id,
  );
  const pt = m.prompt_tokens ?? 0;
  const ct = m.completion_tokens ?? 0;
  await db.runAsync(
    `UPDATE chats SET
       cost = cost + ?,
       total_in = total_in + ?,
       total_out = total_out + ?,
       last_context_tokens = CASE WHEN ? > 0 THEN ? ELSE last_context_tokens END,
       updated_at = ?
     WHERE id = ?`,
    m.cost ?? 0, pt, ct, contextTokens ?? pt + ct, contextTokens ?? pt + ct, Date.now(), m.chat_id,
  );
}

export async function deleteMessage(id: string) {
  const db = await getDb();
  const row = await db.getFirstAsync<{ tools: string | null }>('SELECT tools FROM messages WHERE id = ?', id);
  if (row?.tools) deleteStoredFiles(toolOutputFiles(row.tools));
  await db.runAsync('DELETE FROM messages WHERE id = ?', id);
}

/** Stored files produced by tools (charts, artifacts, generated files) referenced from a message's tools JSON. */
function toolOutputFiles(json: string | null): string[] {
  if (!json) return [];
  try {
    const steps = JSON.parse(json);
    const out: string[] = [];
    for (const s of Array.isArray(steps) ? steps : []) for (const o of s.outputs ?? []) if (o?.name) out.push(o.name);
    return out;
  } catch {
    return [];
  }
}

/** Extra spend outside a reply (e.g. transcribing scanned pages for search). */
export async function addChatCost(chatId: string, cost: number) {
  if (!cost) return;
  const db = await getDb();
  await db.runAsync('UPDATE chats SET cost = cost + ? WHERE id = ?', cost, chatId);
}

// ---------- documents ----------
type DocRow = { id: string; chat_id: string | null; title: string; ext: string; file: string; units: string; scanned: string; indexed: number };

function toDoc(r: DocRow): Doc {
  return { ...r, units: JSON.parse(r.units), scanned: JSON.parse(r.scanned), indexed: !!r.indexed };
}

export async function insertDoc(d: Doc) {
  const db = await getDb();
  await db.runAsync(
    'INSERT INTO docs (id, chat_id, title, ext, file, units, scanned, indexed, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    d.id, d.chat_id, d.title, d.ext, d.file, JSON.stringify(d.units), JSON.stringify(d.scanned), d.indexed ? 1 : 0, Date.now(),
  );
}

export async function getDocs(ids: string[]): Promise<Doc[]> {
  if (!ids.length) return [];
  const db = await getDb();
  const rows = await db.getAllAsync<DocRow>(`SELECT * FROM docs WHERE id IN (${ids.map(() => '?').join(',')})`, ...ids);
  return rows.map(toDoc);
}

export async function claimDocs(ids: string[], chatId: string) {
  if (!ids.length) return;
  const db = await getDb();
  await db.runAsync(`UPDATE docs SET chat_id = ? WHERE id IN (${ids.map(() => '?').join(',')})`, chatId, ...ids);
}

export async function deleteDoc(id: string) {
  const db = await getDb();
  await db.runAsync('DELETE FROM docs WHERE id = ?', id);
}

export async function updateDocUnits(id: string, units: string[]) {
  const db = await getDb();
  await db.runAsync('UPDATE docs SET units = ? WHERE id = ?', JSON.stringify(units), id);
}

export async function saveChunks(docId: string, chunks: { unit: number; text: string; vec: Float32Array | null }[]) {
  const db = await getDb();
  await db.withTransactionAsync(async () => {
    await db.runAsync('DELETE FROM chunks WHERE doc_id = ?', docId);
    for (const c of chunks) {
      await db.runAsync(
        'INSERT INTO chunks (doc_id, unit, text, vec) VALUES (?, ?, ?, ?)',
        docId, c.unit, c.text, c.vec ? new Uint8Array(c.vec.buffer, c.vec.byteOffset, c.vec.byteLength) : null,
      );
    }
    await db.runAsync('UPDATE docs SET indexed = 1 WHERE id = ?', docId);
  });
}

export type Chunk = { id: number; doc_id: string; unit: number; text: string; vec: Float32Array | null };

export async function loadChunks(docIds: string[]): Promise<Chunk[]> {
  if (!docIds.length) return [];
  const db = await getDb();
  const rows = await db.getAllAsync<{ id: number; doc_id: string; unit: number; text: string; vec: Uint8Array | null }>(
    `SELECT * FROM chunks WHERE doc_id IN (${docIds.map(() => '?').join(',')}) ORDER BY doc_id, id`,
    ...docIds,
  );
  return rows.map((r) => ({
    ...r,
    vec: r.vec && r.vec.byteLength ? new Float32Array(r.vec.slice().buffer) : null,
  }));
}

// ---------- export ----------
export async function exportAll() {
  const chats = await listChats();
  const out = [];
  for (const c of chats) out.push({ ...c, messages: await listMessages(c.id) });
  return { app: 'open-llm', version: 1, exported_at: new Date().toISOString(), chats: out };
}

export async function storageStats() {
  const db = await getDb();
  const r = await db.getFirstAsync<{ n: number; bytes: number }>(
    `SELECT (SELECT COUNT(*) FROM chats) AS n,
            (SELECT COALESCE(SUM(LENGTH(content) + COALESCE(LENGTH(reasoning), 0) + COALESCE(LENGTH(tools), 0)), 0) FROM messages)
            + (SELECT COALESCE(SUM(LENGTH(units)), 0) FROM docs)
            + (SELECT COALESCE(SUM(LENGTH(text) + COALESCE(LENGTH(vec), 0)), 0) FROM chunks) AS bytes`,
  );
  return r ?? { n: 0, bytes: 0 };
}
