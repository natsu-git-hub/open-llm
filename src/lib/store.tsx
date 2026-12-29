import Constants from 'expo-constants';
import * as SecureStore from 'expo-secure-store';
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  ApiMessage, Effort, ModelInfo, ToolDef, Usage, estimateCost, fetchModels, isToolsUnsupported, streamChat,
} from './api';
import { buildMessages, chatFiles } from './context';
import { Attachment, isFile } from './images';
import {
  Chat, Message, claimDocs, createChat, deleteAllChats, deleteChat, deleteMessage, finishAssistantMessage,
  getChat, insertMessage, kvGet, kvSet, listChats, listMessages, newId, setChatModel,
} from './db';
import { ToolStep, runTool, stepLabel, storedStep, systemPrompt, toolDefs } from './tools';

export type ThemePref = 'system' | 'light' | 'dark';
export type ModelSort = 'name' | 'cheapest';

export type Settings = {
  baseUrl: string;
  defaultModel: string | null;
  effort: Effort;
  theme: ThemePref;
  modelSort: ModelSort;
  /** Let models call tools (web search, Python, artifacts…). */
  tools: boolean;
  /** Retry pages that need JavaScript through Jina Reader (sends the URL to jina.ai). */
  jinaFallback: boolean;
};

const DEFAULT_SETTINGS: Settings = {
  baseUrl: 'https://api.deepinfra.com/v1/openai',
  defaultModel: null,
  effort: 'medium',
  theme: 'system',
  modelSort: 'name',
  tools: true,
  jinaFallback: false,
};

const KEY_STORE = 'openllm.apiKey';
const TAVILY_STORE = 'openllm.tavilyKey';
const MAX_TOOL_ROUNDS = 8;

export type Streaming = {
  chatId: string;
  messageId: string;
  content: string;
  reasoning: string;
  steps: ToolStep[];
  status: string | null;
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
  devPrefill: { baseUrl: string | null; apiKey: string | null; tavilyKey?: string | null } | null;
  tavilyKey: string;
  saveTavilyKey: (key: string) => Promise<void>;
  /** Models that rejected the tools parameter; tools are skipped for them. */
  noTools: string[];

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
  const [tavilyKey, setTavilyKey] = useState('');
  const [noTools, setNoTools] = useState<string[]>([]);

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
      let tKey = (await SecureStore.getItemAsync(TAVILY_STORE)) ?? '';
      const pre = (Constants.expoConfig?.extra as any)?.devPrefill;
      if (!tKey && __DEV__ && pre?.tavilyKey) {
        tKey = pre.tavilyKey;
        await SecureStore.setItemAsync(TAVILY_STORE, tKey);
      }
      setTavilyKey(tKey);
      setNoTools(await kvGet<string[]>('noTools', []));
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

  const saveTavilyKey = useCallback(async (k: string) => {
    const v = k.trim();
    if (v) await SecureStore.setItemAsync(TAVILY_STORE, v);
    else await SecureStore.deleteItemAsync(TAVILY_STORE);
    setTavilyKey(v);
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
  const noToolsRef = useRef<string[]>([]);
  useEffect(() => {
    noToolsRef.current = noTools;
  }, [noTools]);

  const runAssistant = useCallback(
    async (chatId: string, history: Message[], modelId: string) => {
      const model = modelById(modelId);
      const assistant: Message = {
        id: newId(), chat_id: chatId, role: 'assistant', content: '', reasoning: null, model: modelId,
        created_at: Date.now(), prompt_tokens: null, completion_tokens: null, cost: null, error: null, attachments: null, tools: null,
      };
      await insertMessage(assistant);

      let content = '';
      let reasoning = '';
      let steps: ToolStep[] = [];
      let status: string | null = null;
      let stopped = false;
      let cancelStream: (() => void) | null = null;
      let flushTimer: ReturnType<typeof setTimeout> | null = null;
      const flush = () => {
        flushTimer = null;
        setStreaming({ chatId, messageId: assistant.id, content, reasoning, steps, status });
      };
      const schedule = () => {
        if (!flushTimer) flushTimer = setTimeout(flush, 40);
      };
      const setStatus = (s: string | null) => {
        status = s;
        schedule();
      };
      cancelRef.current = () => {
        stopped = true;
        cancelStream?.();
      };
      setStreaming({ chatId, messageId: assistant.id, content: '', reasoning: '', steps: [], status: null });

      const conn = { baseUrl: settings.baseUrl, apiKey };
      let promptTokens = 0;
      let completionTokens = 0;
      let contextTokens = 0;
      let cost = 0;
      let haveUsage = false;
      let error: string | null = null;

      try {
        const hasFiles = chatFiles(history).length > 0;
        if (hasFiles) setStatus('Reading files…');
        let defs: ToolDef[] | null =
          settings.tools && !noToolsRef.current.includes(modelId)
            ? toolDefs({ search: true, documents: false })
            : null;
        const built = await buildMessages({
          history, model, conn, models, system: systemPrompt(defs ?? []), onStatus: setStatus,
        });
        if (built.extraCost) cost += built.extraCost;
        if (built.retrieval) steps = [built.retrieval];
        if (defs && built.retrievalDocs.length) defs = toolDefs({ search: true, documents: true });
        const messages: ApiMessage[] = built.messages;
        const ctx = {
          chatId, conn, tavilyKey, jinaFallback: settings.jinaFallback,
          files: chatFiles(history), retrievalDocs: built.retrievalDocs, onProgress: (t: string) => setStatus(t),
        };
        setStatus(null);

        for (let round = 0; round < MAX_TOOL_ROUNDS && !stopped; round++) {
          const last = round === MAX_TOOL_ROUNDS - 1;
          let roundText = '';
          let roundUsage: Usage | null = null;
          const sep = content && !content.endsWith('\n\n') ? '\n\n' : '';
          let sepDone = false;
          const stream = streamChat(
            {
              baseUrl: conn.baseUrl, apiKey, model: modelId, messages,
              effort: model?.supportsEffort ? settings.effort : null,
              tools: defs, toolChoice: last ? 'none' : 'auto',
            },
            {
              onContent: (d) => {
                if (!sepDone) {
                  content += sep;
                  sepDone = true;
                }
                content += d;
                roundText += d;
                schedule();
              },
              onReasoning: (d) => {
                reasoning += d;
                schedule();
              },
              onUsage: (u) => {
                roundUsage = u;
              },
            },
          );
          cancelStream = stream.cancel;
          let result;
          try {
            result = await stream.done;
          } catch (e: any) {
            const msg = String(e?.message ?? e);
            if (defs && !roundText && isToolsUnsupported(msg)) {
              // This model can't take tools: remember, and answer without them.
              const next = [...new Set([...noToolsRef.current, modelId])];
              noToolsRef.current = next;
              setNoTools(next);
              kvSet('noTools', next);
              defs = null;
              round--;
              continue;
            }
            throw e;
          } finally {
            cancelStream = null;
          }
          const u = roundUsage as Usage | null;
          if (u) {
            haveUsage = true;
            promptTokens += u.promptTokens;
            completionTokens += u.completionTokens;
            contextTokens = u.promptTokens + u.completionTokens;
            cost += estimateCost(model, u);
          }
          if (stopped || !result.toolCalls.length) break;

          messages.push({ role: 'assistant', content: roundText || null, tool_calls: result.toolCalls });
          for (const call of result.toolCalls) {
            if (stopped) {
              messages.push({ role: 'tool', tool_call_id: call.id, content: 'Stopped by the user.' });
              continue;
            }
            const step: ToolStep = {
              id: call.id, name: call.function.name, args: call.function.arguments,
              status: 'running', summary: stepLabel(call.function.name, call.function.arguments), result: '',
            };
            steps = [...steps, step];
            schedule();
            const r = await runTool(call.function.name, call.function.arguments, ctx);
            const doneStep: ToolStep = {
              ...step, status: r.error ? 'error' : 'done', summary: r.summary, detail: r.detail, result: r.result, outputs: r.outputs,
            };
            steps = steps.map((x) => (x.id === step.id ? doneStep : x));
            status = null;
            schedule();
            messages.push({ role: 'tool', tool_call_id: call.id, content: r.result });
          }
        }
      } catch (e: any) {
        error = e?.message ?? String(e);
      }
      if (flushTimer) clearTimeout(flushTimer);
      cancelRef.current = null;

      const finished: Message = {
        ...assistant,
        content,
        reasoning: reasoning || null,
        prompt_tokens: haveUsage ? promptTokens : null,
        completion_tokens: haveUsage ? completionTokens : null,
        cost: haveUsage || cost ? cost : null,
        error,
        tools: steps.length ? JSON.stringify(steps.map(storedStep)) : null,
      };
      await finishAssistantMessage(finished, contextTokens);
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
    [apiKey, modelById, models, reloadChats, settings.baseUrl, settings.effort, settings.jinaFallback, settings.tools, tavilyKey],
  );

  const send = useCallback(
    async (text: string, attachments: Attachment[] = []) => {
      const body = text.trim();
      if ((!body && !attachments.length) || cancelRef.current || streaming) return;
      const modelId = selectedModelId;
      if (!modelId) throw new Error('Pick a model first');

      let chatId = currentChatIdRef.current;
      if (!chatId) {
        const firstFile = attachments.find(isFile);
        const title = body
          ? body.replace(/\s+/g, ' ').slice(0, 60)
          : firstFile ? firstFile.title : attachments.length > 1 ? 'Images' : 'Image';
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
        attachments: attachments.length ? JSON.stringify(attachments) : null, tools: null,
      };
      await claimDocs(attachments.filter(isFile).map((a) => a.docId), chatId);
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
    chats, currentChat, messages, streaming, selectedModelId, selectedModel, devPrefill, tavilyKey, saveTavilyKey, noTools,
    saveProvider, refreshModels, updateSettings, selectModel, toggleFavorite, newChat, openChat,
    send, stop, regenerate, removeChat, wipeAll, modelById, totalCost,
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
