import Constants from 'expo-constants';
import * as SecureStore from 'expo-secure-store';
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  ApiMessage, ContentPart, Effort, ModelInfo, Usage, estimateCost, fetchModels, splitThink, streamChat,
} from './api';
import { Attachment, parseAttachments, toDataUrl } from './images';
import {
  Chat, Message, createChat, deleteAllChats, deleteChat, deleteMessage, finishAssistantMessage,
  getChat, insertMessage, kvGet, kvSet, listChats, listMessages, newId, setChatModel,
} from './db';

export type ThemePref = 'system' | 'light' | 'dark';
export type ModelSort = 'name' | 'cheapest';

export type Settings = {
  baseUrl: string;
  defaultModel: string | null;
  effort: Effort;
  theme: ThemePref;
  modelSort: ModelSort;
};

const DEFAULT_SETTINGS: Settings = {
  baseUrl: 'https://api.deepinfra.com/v1/openai',
  defaultModel: null,
  effort: 'medium',
  theme: 'system',
  modelSort: 'name',
};

const KEY_STORE = 'openllm.apiKey';

export type Streaming = {
  chatId: string;
  messageId: string;
  content: string;
  reasoning: string;
};

type AppState = {
  ready: boolean;
  settings: Settings;
  hasKey: boolean;
  apiKey: string;
  models: ModelInfo[];
  modelsLoading: boolean;
  modelsError: string | null;
  favorites: string[];
  recents: string[];
  chats: Chat[];
  currentChat: Chat | null;
  messages: Message[];
  streaming: Streaming | null;
  selectedModelId: string | null;
  selectedModel: ModelInfo | undefined;
  devPrefill: { baseUrl: string | null; apiKey: string | null } | null;

  saveProvider: (baseUrl: string, apiKey: string) => Promise<number>;
  refreshModels: () => Promise<void>;
  updateSettings: (p: Partial<Settings>) => Promise<void>;
  selectModel: (id: string) => Promise<void>;
  toggleFavorite: (id: string) => Promise<void>;
  newChat: () => void;
  openChat: (id: string) => Promise<void>;
  send: (text: string, attachments?: Attachment[]) => Promise<void>;
  stop: () => void;
  regenerate: () => Promise<void>;
  removeChat: (id: string) => Promise<void>;
  wipeAll: () => Promise<void>;
  modelById: (id: string | null | undefined) => ModelInfo | undefined;
  /** All-time spend across every chat, including deleted ones. */
  totalCost: number;
};

const Ctx = createContext<AppState | null>(null);

export function useApp() {
  const v = useContext(Ctx);
  if (!v) throw new Error('useApp outside AppProvider');
  return v;
}

/**
 * History sent to the model: every finished, non-errored message, reasoning stripped.
 * Images are sent as OpenAI `image_url` parts when the model can see; otherwise they're noted in text.
 */
async function toApiMessages(msgs: Message[], vision: boolean): Promise<ApiMessage[]> {
  const out: ApiMessage[] = [];
  for (const m of msgs) {
    if (m.role === 'assistant') {
      if (m.error && !m.content) continue;
      const answer = splitThink(m.content).answer;
      if (answer.trim()) out.push({ role: 'assistant', content: answer });
      continue;
    }
    const images = parseAttachments(m.attachments);
    if (!images.length) {
      if (m.content.trim()) out.push({ role: 'user', content: m.content });
      continue;
    }
    if (!vision) {
      const note = `[${images.length} image${images.length > 1 ? 's' : ''} attached, not shown: this model can't read images]`;
      out.push({ role: 'user', content: m.content.trim() ? `${m.content}\n\n${note}` : note });
      continue;
    }
    const parts: ContentPart[] = [];
    if (m.content.trim()) parts.push({ type: 'text', text: m.content });
    for (const a of images) {
      try {
        parts.push({ type: 'image_url', image_url: { url: await toDataUrl(a) } });
      } catch {
        parts.push({ type: 'text', text: '[image missing on device]' });
      }
    }
    out.push({ role: 'user', content: parts });
  }
  return out;
}

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [ready, setReady] = useState(false);
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [apiKey, setApiKey] = useState('');
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [favorites, setFavorites] = useState<string[]>([]);
  const [recents, setRecents] = useState<string[]>([]);
  const [chats, setChats] = useState<Chat[]>([]);
  const [currentChatId, setCurrentChatId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [streaming, setStreaming] = useState<Streaming | null>(null);
  const [draftModel, setDraftModel] = useState<string | null>(null);
  const [totalCost, setTotalCost] = useState(0);

  const devPrefill = useMemo(() => {
    const p = (Constants.expoConfig?.extra as any)?.devPrefill;
    return __DEV__ && p && (p.apiKey || p.baseUrl) ? p : null;
  }, []);

  const cancelRef = useRef<(() => void) | null>(null);
  const currentChatIdRef = useRef<string | null>(null);
  useEffect(() => {
    currentChatIdRef.current = currentChatId;
  }, [currentChatId]);

  const modelById = useCallback((id: string | null | undefined) => models.find((m) => m.id === id), [models]);

  const reloadChats = useCallback(async () => setChats(await listChats()), []);

  // ---------- boot ----------
  useEffect(() => {
    (async () => {
      const s = { ...DEFAULT_SETTINGS, ...(await kvGet<Partial<Settings>>('settings', {})) };
      let key = (await SecureStore.getItemAsync(KEY_STORE)) ?? '';
      setSettings(s);
      setApiKey(key);
      setModels(await kvGet<ModelInfo[]>('models', []));
      setFavorites(await kvGet<string[]>('favorites', []));
      setRecents(await kvGet<string[]>('recents', []));
      await reloadChats();
      // All-time total: seeded once from existing chats, then only ever added to.
      let total = await kvGet<number | null>('totalCost', null);
      if (total == null) {
        total = (await listChats()).reduce((sum, ch) => sum + (ch.cost || 0), 0);
        await kvSet('totalCost', total);
      }
      setTotalCost(total);
      setReady(true);
      // Refresh the model list in the background so prices/context stay current.
      if (key) {
        fetchModels(s.baseUrl, key)
          .then(async (m) => {
            setModels(m);
            await kvSet('models', m);
          })
          .catch(() => {});
      }
    })();
  }, [reloadChats]);

  // ---------- settings ----------
  const updateSettings = useCallback(async (p: Partial<Settings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...p };
      kvSet('settings', next);
      return next;
    });
  }, []);

  const saveProvider = useCallback(async (baseUrl: string, key: string) => {
    const url = baseUrl.trim().replace(/\/+$/, '');
    const m = await fetchModels(url, key.trim());
    await SecureStore.setItemAsync(KEY_STORE, key.trim());
    setApiKey(key.trim());
    setModels(m);
    await kvSet('models', m);
    setSettings((prev) => {
      const pick =
        prev.defaultModel && m.some((x) => x.id === prev.defaultModel)
          ? prev.defaultModel
          : (m.find((x) => x.id === 'openai/gpt-oss-120b') ?? m[0])?.id ?? null;
      const next = { ...prev, baseUrl: url, defaultModel: pick };
      kvSet('settings', next);
      return next;
    });
    return m.length;
  }, []);

  const refreshModels = useCallback(async () => {
    if (!apiKey) return;
    setModelsLoading(true);
    setModelsError(null);
    try {
      const m = await fetchModels(settings.baseUrl, apiKey);
      setModels(m);
      await kvSet('models', m);
    } catch (e: any) {
      setModelsError(e?.message ?? String(e));
    } finally {
      setModelsLoading(false);
    }
  }, [apiKey, settings.baseUrl]);

  // ---------- model selection ----------
  const currentChat = useMemo(() => chats.find((c) => c.id === currentChatId) ?? null, [chats, currentChatId]);
  const selectedModelId = currentChat?.model ?? draftModel ?? settings.defaultModel;
  const selectedModel = modelById(selectedModelId);

  const selectModel = useCallback(
    async (id: string) => {
      setRecents((prev) => {
        const next = [id, ...prev.filter((x) => x !== id)].slice(0, 5);
        kvSet('recents', next);
        return next;
      });
      const chatId = currentChatIdRef.current;
      if (chatId) {
        await setChatModel(chatId, id);
        await reloadChats();
      } else {
        setDraftModel(id);
      }
    },
    [reloadChats],
  );

  const toggleFavorite = useCallback(async (id: string) => {
    setFavorites((prev) => {
      const next = prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id];
      kvSet('favorites', next);
      return next;
    });
  }, []);

  // ---------- chats ----------
  const newChat = useCallback(() => {
    if (cancelRef.current) return; // keep it simple: finish or stop the current reply first
    currentChatIdRef.current = null;
    setCurrentChatId(null);
    setMessages([]);
    setDraftModel(null);
  }, []);

  const openChat = useCallback(async (id: string) => {
    if (cancelRef.current) return;
    currentChatIdRef.current = id;
    setCurrentChatId(id);
    setMessages(await listMessages(id));
  }, []);

  const removeChat = useCallback(
    async (id: string) => {
      if (streaming?.chatId === id) return;
      await deleteChat(id);
      if (currentChatIdRef.current === id) {
        setCurrentChatId(null);
        setMessages([]);
      }
      await reloadChats();
    },
    [reloadChats, streaming],
  );

  const wipeAll = useCallback(async () => {
    cancelRef.current?.();
    await deleteAllChats();
    setCurrentChatId(null);
    setMessages([]);
    await reloadChats();
  }, [reloadChats]);

  // ---------- streaming ----------
  const runAssistant = useCallback(
    async (chatId: string, history: Message[], modelId: string) => {
      const model = modelById(modelId);
      const apiMessages = await toApiMessages(history, model?.vision ?? false);
      const assistant: Message = {
        id: newId(), chat_id: chatId, role: 'assistant', content: '', reasoning: null, model: modelId,
        created_at: Date.now(), prompt_tokens: null, completion_tokens: null, cost: null, error: null, attachments: null,
      };
      await insertMessage(assistant);

      let content = '';
      let reasoning = '';
      let usage: Usage | null = null;
      let flushTimer: ReturnType<typeof setTimeout> | null = null;
      const flush = () => {
        flushTimer = null;
        setStreaming({ chatId, messageId: assistant.id, content, reasoning });
      };
      const schedule = () => {
        if (!flushTimer) flushTimer = setTimeout(flush, 40);
      };
      setStreaming({ chatId, messageId: assistant.id, content: '', reasoning: '' });

      const { done, cancel } = streamChat(
        {
          baseUrl: settings.baseUrl,
          apiKey,
          model: modelId,
          messages: apiMessages,
          effort: model?.supportsEffort ? settings.effort : null,
        },
        {
          onContent: (d) => {
            content += d;
            schedule();
          },
          onReasoning: (d) => {
            reasoning += d;
            schedule();
          },
          onUsage: (u) => {
            usage = u;
          },
        },
      );
      cancelRef.current = cancel;

      let error: string | null = null;
      try {
        await done;
      } catch (e: any) {
        error = e?.message ?? String(e);
      }
      if (flushTimer) clearTimeout(flushTimer);
      cancelRef.current = null;

      const u = usage as Usage | null;
      const finished: Message = {
        ...assistant,
        content,
        reasoning: reasoning || null,
        prompt_tokens: u?.promptTokens ?? null,
        completion_tokens: u?.completionTokens ?? null,
        cost: u ? estimateCost(model, u) : null,
        error,
      };
      await finishAssistantMessage(finished);
      if (finished.cost) {
        const add = finished.cost;
        setTotalCost((prev) => {
          const next = prev + add;
          kvSet('totalCost', next);
          return next;
        });
      }
      setStreaming(null);
      if (currentChatIdRef.current === chatId) setMessages((prev) => [...prev, finished]);
      await reloadChats();
    },
    [apiKey, modelById, reloadChats, settings.baseUrl, settings.effort],
  );

  const send = useCallback(
    async (text: string, attachments: Attachment[] = []) => {
      const body = text.trim();
      if ((!body && !attachments.length) || cancelRef.current || streaming) return;
      const modelId = selectedModelId;
      if (!modelId) throw new Error('Pick a model first');

      let chatId = currentChatIdRef.current;
      if (!chatId) {
        const title = body ? body.replace(/\s+/g, ' ').slice(0, 60) : attachments.length > 1 ? 'Images' : 'Image';
        const chat = await createChat(title, modelId);
        chatId = chat.id;
        setCurrentChatId(chatId);
        currentChatIdRef.current = chatId;
        setDraftModel(null);
        await reloadChats();
      }
      const userMsg: Message = {
        id: newId(), chat_id: chatId, role: 'user', content: body, reasoning: null, model: null,
        created_at: Date.now(), prompt_tokens: null, completion_tokens: null, cost: null, error: null,
        attachments: attachments.length ? JSON.stringify(attachments) : null,
      };
      await insertMessage(userMsg);
      const history = [...(currentChatIdRef.current === chatId ? messages : []), userMsg];
      setMessages(history);
      await runAssistant(chatId, history, modelId);
    },
    [messages, reloadChats, runAssistant, selectedModelId, streaming],
  );

  const stop = useCallback(() => {
    cancelRef.current?.();
  }, []);

  const regenerate = useCallback(async () => {
    const chatId = currentChatIdRef.current;
    if (!chatId || cancelRef.current || !selectedModelId) return;
    const last = messages[messages.length - 1];
    if (!last || last.role !== 'assistant') return;
    await deleteMessage(last.id);
    const history = messages.slice(0, -1);
    setMessages(history);
    await runAssistant(chatId, history, selectedModelId);
  }, [messages, runAssistant, selectedModelId]);

  // Keep the current chat's messages in sync if the chat row disappears.
  useEffect(() => {
    if (currentChatId && ready) {
      getChat(currentChatId).then((c) => {
        if (!c) {
          setCurrentChatId(null);
          setMessages([]);
        }
      });
    }
  }, [currentChatId, ready]);

  const value: AppState = {
    ready, settings, hasKey: !!apiKey, apiKey, models, modelsLoading, modelsError, favorites, recents,
    chats, currentChat, messages, streaming, selectedModelId, selectedModel, devPrefill,
    saveProvider, refreshModels, updateSettings, selectModel, toggleFavorite, newChat, openChat,
    send, stop, regenerate, removeChat, wipeAll, modelById, totalCost,
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
