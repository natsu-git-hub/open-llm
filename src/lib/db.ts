import * as SQLite from 'expo-sqlite';
import { deleteAllAttachments, deleteAttachments, parseAttachments } from './images';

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
      `);
      // migrations
      const cols = await db.getAllAsync<{ name: string }>('PRAGMA table_info(messages)');
      if (!cols.some((c) => c.name === 'attachments')) {
        await db.execAsync('ALTER TABLE messages ADD COLUMN attachments TEXT');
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
  await db.runAsync('DELETE FROM messages WHERE chat_id = ?', id);
  await db.runAsync('DELETE FROM chats WHERE id = ?', id);
}

export async function deleteAllChats() {
  const db = await getDb();
  await db.execAsync('DELETE FROM messages; DELETE FROM chats;');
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
    `INSERT INTO messages (id, chat_id, role, content, reasoning, model, created_at, prompt_tokens, completion_tokens, cost, error, attachments)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    m.id, m.chat_id, m.role, m.content, m.reasoning, m.model, m.created_at,
    m.prompt_tokens, m.completion_tokens, m.cost, m.error, m.attachments,
  );
  await db.runAsync('UPDATE chats SET updated_at = ? WHERE id = ?', Date.now(), m.chat_id);
}

export async function finishAssistantMessage(m: Message) {
  const db = await getDb();
  await db.runAsync(
    `UPDATE messages SET content = ?, reasoning = ?, prompt_tokens = ?, completion_tokens = ?, cost = ?, error = ? WHERE id = ?`,
    m.content, m.reasoning, m.prompt_tokens, m.completion_tokens, m.cost, m.error, m.id,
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
    m.cost ?? 0, pt, ct, pt + ct, pt + ct, Date.now(), m.chat_id,
  );
}

export async function deleteMessage(id: string) {
  const db = await getDb();
  await db.runAsync('DELETE FROM messages WHERE id = ?', id);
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
            (SELECT COALESCE(SUM(LENGTH(content) + COALESCE(LENGTH(reasoning), 0)), 0) FROM messages) AS bytes`,
  );
  return r ?? { n: 0, bytes: 0 };
}
