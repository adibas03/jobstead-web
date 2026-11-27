/**
 * OpenAI-compatible provider calls (brief §2).
 *
 * BYOK KEY HANDLING: the user's key arrives in a request header, is passed to
 * these functions as an argument, is placed in the Authorization header of
 * ONE outbound fetch to the user's own base URL, and goes out of scope when
 * the request ends. It is never assigned to module/global state, never put in
 * a cache key, never written to KV or a Durable Object, and never logged.
 * There is no logging anywhere in this Worker (see wrangler.toml:
 * observability disabled).
 */

export interface ProviderTarget {
  baseUrl: string;
  apiKey: string;
  model: string;
  maxTokens?: number;
}

/** Only public https endpoints. Rejects IP literals and local names. */
export function safeBaseUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.username || u.password) return null;
  const h = u.hostname.toLowerCase();
  if (
    h === 'localhost' ||
    h.endsWith('.localhost') ||
    h.endsWith('.local') ||
    h.endsWith('.internal') ||
    !h.includes('.') ||
    /^[\d.]+$/.test(h) ||
    h.includes(':') ||
    h.startsWith('[')
  ) {
    return null;
  }
  return u.toString().replace(/\/+$/, '');
}

export class ProviderError extends Error {
  constructor(
    public status: number,
    public kind: 'auth' | 'upstream' | 'network',
  ) {
    super(`provider ${kind} ${status}`);
  }
}

/** GET {base}/models. Returns null if the endpoint doesn't list models. */
export async function listModels(baseUrl: string, apiKey: string): Promise<string[] | null> {
  let res: Response;
  try {
    res = await fetch(`${baseUrl}/models`, { headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' } });
  } catch {
    return null;
  }
  if (res.status === 401 || res.status === 403) throw new ProviderError(res.status, 'auth');
  if (!res.ok) return null;
  try {
    const json = (await res.json()) as { data?: Array<{ id?: string }> } | Array<{ id?: string }>;
    const arr = Array.isArray(json) ? json : json.data;
    const ids = (arr ?? []).map((m) => m?.id).filter((x): x is string => typeof x === 'string');
    return ids.length ? [...new Set(ids)].sort() : null;
  } catch {
    return null;
  }
}

/**
 * Start a streaming chat completion. Resolves once headers arrive; yields
 * content deltas. Throws ProviderError for non-2xx.
 */
export async function* streamChat(
  t: ProviderTarget,
  messages: unknown[],
  signal?: AbortSignal,
): AsyncGenerator<string, { finished: boolean }> {
  const body: Record<string, unknown> = { model: t.model, messages, stream: true };
  if (t.maxTokens) body.max_tokens = t.maxTokens;
  let res: Response;
  try {
    res = await fetch(`${t.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${t.apiKey}`,
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
      body: JSON.stringify(body),
      signal,
    });
  } catch {
    throw new ProviderError(0, 'network');
  }
  if (res.status === 401 || res.status === 403) throw new ProviderError(res.status, 'auth');
  if (!res.ok || !res.body) throw new ProviderError(res.status, 'upstream');

  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = '';
  let finished = false;
  for (;;) {
    let r: ReadableStreamReadResult<string>;
    try {
      r = await reader.read();
    } catch {
      return { finished: false };
    }
    if (r.done) break;
    buf += r.value;
    let nl: number;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') {
        finished = true;
        continue;
      }
      let j: { choices?: Array<{ delta?: { content?: string | null }; finish_reason?: string | null }>; error?: unknown };
      try {
        j = JSON.parse(data);
      } catch {
        continue;
      }
      if (j.error) throw new ProviderError(502, 'upstream');
      const c = j.choices?.[0];
      if (c?.delta?.content) yield c.delta.content;
      if (c?.finish_reason) finished = true;
    }
  }
  return { finished };
}
