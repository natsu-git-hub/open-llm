import { fetch } from 'expo/fetch';

export type Effort = 'none' | 'low' | 'medium' | 'high';

export type ModelInfo = {
  id: string;
  name: string; // short name, e.g. gpt-oss-120b
  provider: string; // e.g. openai
  contextLength: number | null;
  priceIn: number | null; // USD per 1M tokens
  priceOut: number | null;
  supportsEffort: boolean;
  reasoning: boolean;
  vision: boolean;
};

export type Usage = {
  promptTokens: number;
  completionTokens: number;
  cost: number | null; // provider-reported, if any
};

function trimSlash(url: string) {
  return url.replace(/\/+$/, '');
}

function headers(apiKey: string) {
  return { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' };
}

async function errorText(res: { status: number; text: () => Promise<string> }) {
  let body = '';
  try {
    body = await res.text();
    const j = JSON.parse(body);
    body = j?.error?.message ?? j?.detail?.error ?? j?.detail ?? j?.message ?? body;
  } catch {
    /* keep raw body */
  }
  if (typeof body !== 'string') body = JSON.stringify(body);
  return `HTTP ${res.status}${body ? `: ${body.slice(0, 300)}` : ''}`;
}

/** Fetch the model list. Works with any OpenAI-compatible /models; uses DeepInfra metadata when present. */
export async function fetchModels(baseUrl: string, apiKey: string): Promise<ModelInfo[]> {
  const res = await fetch(`${trimSlash(baseUrl)}/models`, { headers: headers(apiKey) });
  if (!res.ok) throw new Error(await errorText(res));
  const json = await res.json();
  const data: any[] = Array.isArray(json) ? json : json.data ?? [];
  const models: ModelInfo[] = [];
  for (const m of data) {
    const meta = m.metadata ?? null;
    const tags: string[] = meta?.tags ?? [];
    // DeepInfra tags every model; keep chat models only. Other providers: keep everything.
    if (meta && tags.length && !tags.includes('chat')) continue;
    const id: string = m.id;
    const slash = id.indexOf('/');
    models.push({
      id,
      name: slash >= 0 ? id.slice(slash + 1) : id,
      provider: slash >= 0 ? id.slice(0, slash) : (m.owned_by ?? ''),
      contextLength: meta?.context_length ?? m.context_length ?? null,
      priceIn: meta?.pricing?.input_tokens ?? null,
      priceOut: meta?.pricing?.output_tokens ?? null,
      supportsEffort: tags.includes('reasoning_effort'),
      reasoning: tags.includes('reasoning') || tags.includes('reasoning_effort'),
      vision: tags.includes('vision') || tags.includes('vlm'),
    });
  }
  models.sort((a, b) => a.name.localeCompare(b.name));
  return models;
}

export type StreamHandlers = {
  onContent: (delta: string) => void;
  onReasoning: (delta: string) => void;
  onUsage: (u: Usage) => void;
};

export type ContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } };

export type ApiMessage = { role: 'user' | 'assistant' | 'system'; content: string | ContentPart[] };

export type ChatRequest = {
  baseUrl: string;
  apiKey: string;
  model: string;
  messages: ApiMessage[];
  effort?: Effort | null;
};

/**
 * Stream a chat completion (OpenAI SSE format). Resolves when the stream ends.
 * Call the returned `cancel` to stop early.
 */
export function streamChat(req: ChatRequest, h: StreamHandlers) {
  const controller = new AbortController();
  let reader: { cancel: () => Promise<void> } | null = null;
  let cancelled = false;

  const done = (async () => {
    const body: Record<string, unknown> = {
      model: req.model,
      messages: req.messages,
      stream: true,
      stream_options: { include_usage: true },
    };
    if (req.effort) body.reasoning_effort = req.effort;

    const res = await fetch(`${trimSlash(req.baseUrl)}/chat/completions`, {
      method: 'POST',
      headers: { ...headers(req.apiKey), Accept: 'text/event-stream' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(await errorText(res));
    if (!res.body) throw new Error('No response body');

    const r = res.body.getReader();
    reader = r;
    const decoder = new TextDecoder();
    let buffer = '';

    const handleLine = (line: string) => {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) return;
      const payload = trimmed.slice(5).trim();
      if (!payload || payload === '[DONE]') return;
      let evt: any;
      try {
        evt = JSON.parse(payload);
      } catch {
        return;
      }
      if (evt.error) throw new Error(evt.error.message ?? JSON.stringify(evt.error));
      const delta = evt.choices?.[0]?.delta;
      if (delta) {
        const reasoning = delta.reasoning_content ?? delta.reasoning;
        if (reasoning) h.onReasoning(reasoning);
        if (delta.content) h.onContent(delta.content);
      }
      if (evt.usage) {
        h.onUsage({
          promptTokens: evt.usage.prompt_tokens ?? 0,
          completionTokens: evt.usage.completion_tokens ?? 0,
          cost: typeof evt.usage.estimated_cost === 'number' ? evt.usage.estimated_cost : null,
        });
      }
    };

    while (true) {
      const { done: finished, value } = await r.read();
      if (finished) break;
      buffer += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        handleLine(buffer.slice(0, nl));
        buffer = buffer.slice(nl + 1);
      }
    }
    buffer += decoder.decode();
    if (buffer) handleLine(buffer);
  })().catch((e) => {
    if (cancelled) return; // user pressed stop
    throw e;
  });

  return {
    done,
    cancel: () => {
      cancelled = true;
      try {
        controller.abort();
      } catch {
        /* ignore */
      }
      reader?.cancel().catch(() => {});
    },
  };
}

/** Split `<think>…</think>` blocks out of content for models that inline their reasoning. */
export function splitThink(content: string): { reasoning: string; answer: string; thinking: boolean } {
  const start = content.indexOf('<think>');
  if (start < 0 || content.slice(0, start).trim()) return { reasoning: '', answer: content, thinking: false };
  const end = content.indexOf('</think>', start);
  if (end < 0) return { reasoning: content.slice(start + 7), answer: '', thinking: true };
  return { reasoning: content.slice(start + 7, end), answer: content.slice(end + 8).replace(/^\s+/, ''), thinking: false };
}

export function estimateCost(m: ModelInfo | undefined, u: Usage) {
  if (u.cost != null) return u.cost;
  if (!m || m.priceIn == null || m.priceOut == null) return 0;
  return (u.promptTokens * m.priceIn + u.completionTokens * m.priceOut) / 1_000_000;
}

export function formatCost(usd: number) {
  if (usd === 0) return '$0.00';
  if (usd < 0.0001) return '<$0.0001';
  if (usd < 1) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(2)}`;
}

export function formatTokens(n: number | null) {
  if (n == null) return '?';
  if (n >= 1_000_000) return `${+(n / 1_000_000).toFixed(n % 1_000_000 ? 1 : 0)}M`;
  if (n >= 1000) return `${Math.round(n / 1000)}K`;
  return String(n);
}

/** Input + output USD per 1M tokens; null when the provider lists no price. */
export function combinedPrice(m: ModelInfo) {
  if (m.priceIn == null || m.priceOut == null) return null;
  return m.priceIn + m.priceOut;
}

export function formatPrice(p: number | null) {
  if (p == null) return '?';
  return `$${p < 0.1 ? p.toFixed(3) : p.toFixed(2)}`;
}
