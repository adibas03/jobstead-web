/**
 * Provider calls (brief §2): list models, stream a chat completion. This file
 * sends the request and reads the response; the request itself (URL, headers,
 * auth) is built by ./providers.ts, per provider.
 *
 * BYOK KEY HANDLING: the user's key arrives in a request header, is passed to
 * these functions as an argument, is placed in the auth header of
 * ONE outbound fetch to the user's own base URL, and goes out of scope when
 * the request ends. It is never assigned to module/global state, never put in
 * a cache key, never written to KV or a Durable Object, and never logged.
 * There is no logging anywhere in this Worker (see wrangler.toml:
 * observability disabled).
 *
 * Never bind the key to a variable: callers read it at the call, and
 * buildRequest()'s Request goes straight into fetch().
 */

import { ENDPOINT, buildRequest, isKeyRejected, modelIdFor } from './providers';

export interface ProviderTarget {
  baseUrl: string;
  apiKey: string;
  model: string;
  maxTokens?: number;
}

/** How a provider stream ended. */
export interface StreamEnd {
  finished: boolean;
  /** The reply stopped at the length limit (max_tokens), not where the model meant to. */
  truncated: boolean;
}

/** A target before the key is attached: the key is added only at the call. */
export type PreProviderTarget = Omit<ProviderTarget, 'apiKey'>;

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

/** Ask the provider's model-list endpoint (see providers.ts). Returns null if it doesn't list models. */
export async function listModels(baseUrl: string, apiKey: string): Promise<string[] | null> {
  let res: Response;
  try {
    res = await fetch(buildRequest(ENDPOINT.models, baseUrl, apiKey));
  } catch {
    return null;
  }
  if (await isKeyRejected(baseUrl, res)) throw new ProviderError(res.status, 'auth');
  if (!res.ok) return null;
  try {
    const json = (await res.json()) as { data?: Array<{ id?: string }> } | Array<{ id?: string }>;
    const arr = Array.isArray(json) ? json : json.data;
    const ids = (arr ?? [])
      .map((m) => m?.id)
      .filter((x): x is string => typeof x === 'string')
      .map((id) => modelIdFor(baseUrl, id));
    return ids.length ? [...new Set(ids)].sort() : null;
  } catch {
    return null;
  }
}

/**
 * Start a streaming chat completion at the provider's chat endpoint (see
 * providers.ts). Resolves once headers arrive; yields
 * content deltas. Throws ProviderError for non-2xx.
 *
 * Returns `finished` when the provider ended the reply, and `truncated` when
 * it ended because the reply hit max_tokens (finish_reason "length").
 */
export async function* streamChat(
  t: ProviderTarget,
  messages: unknown[],
  signal?: AbortSignal,
): AsyncGenerator<string, StreamEnd> {
  const body: Record<string, unknown> = { model: t.model, messages, stream: true };
  if (t.maxTokens) body.max_tokens = t.maxTokens;
  let res: Response;
  try {
    res = await fetch(buildRequest(ENDPOINT.chat, t.baseUrl, t.apiKey, body), { signal });
  } catch {
    throw new ProviderError(0, 'network');
  }
  if (await isKeyRejected(t.baseUrl, res)) throw new ProviderError(res.status, 'auth');
  if (!res.ok || !res.body) throw new ProviderError(res.status, 'upstream');

  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = '';
  let finished = false;
  let truncated = false;
  for (;;) {
    let r: ReadableStreamReadResult<string>;
    try {
      r = await reader.read();
    } catch {
      return { finished: false, truncated };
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
      if (c?.finish_reason === 'length') truncated = true;
    }
  }
  return { finished, truncated };
}
