import {
  CONSENT_VERSION,
  HEADER_BYOK_BASE,
  HEADER_BYOK_KEY,
  HEADER_CLIENT,
  HEADER_CONSENT,
  HEADER_SESSION,
  type ApiError,
  type ChatRequest,
  type DerivedCounters,
  type FeedbackChoice,
  type Status,
  type TagEvent,
} from '@jobstead/shared';
import { COUNTERS_URL, PROXY_URL } from './config';
import { browserId, sessionId } from './storage';

/** The user's own key lives only in this tab's memory (see store.ts). */
export interface Byok {
  baseUrl: string;
  key: string;
  model: string;
}

function headers(consent: boolean, byok?: Pick<Byok, 'baseUrl' | 'key'> | null): Record<string, string> {
  const h: Record<string, string> = {
    [HEADER_CLIENT]: browserId(),
    [HEADER_SESSION]: sessionId(),
  };
  if (consent) h[HEADER_CONSENT] = CONSENT_VERSION;
  if (byok) {
    h[HEADER_BYOK_BASE] = byok.baseUrl;
    h[HEADER_BYOK_KEY] = byok.key;
  }
  return h;
}

export async function fetchStatus(): Promise<Status | null> {
  if (!PROXY_URL) return null;
  try {
    const r = await fetch(`${PROXY_URL}/v1/status`, { headers: headers(false) });
    return r.ok ? ((await r.json()) as Status) : null;
  } catch {
    return null;
  }
}

export async function fetchCounters(): Promise<DerivedCounters | null> {
  if (!COUNTERS_URL) return null;
  try {
    const r = await fetch(`${COUNTERS_URL}/v1/counters`);
    return r.ok ? ((await r.json()) as DerivedCounters) : null;
  } catch {
    return null;
  }
}

/** null = endpoint doesn't list models (use the free-text field). Throws ApiError on a bad key. */
export async function fetchModels(byok: Pick<Byok, 'baseUrl' | 'key'>): Promise<string[] | null> {
  const r = await fetch(`${PROXY_URL}/v1/models`, { method: 'POST', headers: headers(true, byok) });
  if (!r.ok) throw (await r.json().catch(() => ({ code: 'internal', message: 'Request failed.' }))) as ApiError;
  return ((await r.json()) as { models: string[] | null }).models;
}

export async function sendFeedback(token: string, choice: FeedbackChoice): Promise<boolean> {
  try {
    const r = await fetch(`${PROXY_URL}/v1/feedback`, {
      method: 'POST',
      headers: { ...headers(true), 'Content-Type': 'application/json' },
      body: JSON.stringify({ token, choice }),
    });
    return r.ok;
  } catch {
    return false;
  }
}

export interface StreamHandlers {
  onMeta?: (m: { version: string; commit: string }) => void;
  onText: (t: string) => void;
  onTag?: (t: TagEvent) => void;
  onStatus?: (s: Status) => void;
}

export type StreamOutcome =
  | { ok: true; truncated: boolean }
  | { ok: false; kind: 'offline' }
  | { ok: false; kind: 'dropped' }
  | { ok: false; kind: 'http'; error: ApiError; http: number };

/**
 * POST /v1/chat and read the SSE stream. Never throws.
 * - offline: the request never reached the server
 * - http: the server answered with an error before streaming
 * - dropped: the stream broke or the server reported a mid-reply failure
 */
export async function streamChat(
  req: ChatRequest,
  byok: Byok | null,
  h: StreamHandlers,
  signal?: AbortSignal,
): Promise<StreamOutcome> {
  let res: Response;
  try {
    res = await fetch(`${PROXY_URL}/v1/chat`, {
      method: 'POST',
      headers: { ...headers(true, byok), 'Content-Type': 'application/json' },
      body: JSON.stringify(byok ? { ...req, model: byok.model } : req),
      signal,
    });
  } catch {
    return { ok: false, kind: 'offline' };
  }
  if (!res.ok || !res.body) {
    const error = (await res.json().catch(() => ({ code: 'internal', message: 'Request failed.' }))) as ApiError;
    return { ok: false, kind: 'http', error, http: res.status };
  }

  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = '';
  let done = false;
  let truncated = false;
  try {
    for (;;) {
      const r = await reader.read();
      if (r.done) break;
      buf += r.value;
      let i: number;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const ev = /^event: (.+)$/m.exec(block)?.[1];
        const raw = /^data: (.*)$/m.exec(block)?.[1];
        if (!ev || raw == null) continue;
        let data: any;
        try {
          data = JSON.parse(raw);
        } catch {
          continue;
        }
        if (ev === 'text') h.onText(data.t);
        else if (ev === 'tag') h.onTag?.(data);
        else if (ev === 'meta') h.onMeta?.(data);
        else if (ev === 'status' && data) h.onStatus?.(data);
        else if (ev === 'error') return { ok: false, kind: 'dropped' };
        else if (ev === 'done') {
          done = true;
          truncated = data?.truncated === true;
        }
      }
    }
  } catch {
    return { ok: false, kind: 'dropped' };
  }
  return done ? { ok: true, truncated } : { ok: false, kind: 'dropped' };
}
