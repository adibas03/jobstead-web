/**
 * Jobstead Proxy Worker.
 *
 * Routes (all under strict CORS, app origin only):
 *   GET  /v1/status    allowance + versions for the limit line
 *   POST /v1/models    BYOK model discovery: live call to the provider's model list (providers.ts)
 *   POST /v1/chat      chat or export, streamed as SSE
 *   POST /v1/feedback  "I applied" / "I skipped"
 *
 * NEVER-STORE (brief §8, §9.2): this Worker never writes conversation
 * content, uploads, prompts, resumes, profiles, keys or identifiers to KV, a
 * Durable Object, the Cache API, or logs. There is no console.* call in this
 * codebase and observability/logpush are disabled in wrangler.toml. Content
 * exists only in memory for the duration of one request. The only writes
 * are:
 *   - KV: the public Jobstead.md body + version list (cache)
 *   - LimitsDO: one-way HMAC keys and integer usage counts, wiped per window
 *   - CountersDO: +1 on (dimension, coarse bucket, outcome)
 *
 * KEYS: never bind a provider key (the BYOK header or SHARED_API_KEY) to a
 * variable. Check presence with `!!c.req.header(HEADER_BYOK_KEY)` and read
 * the value only inside the provider call (see provider.ts).
 */
import { Hono, type Context } from 'hono';
import {
  CONSENT_VERSION,
  EXPORT_BEGIN,
  HEADER_BYOK_BASE,
  HEADER_BYOK_KEY,
  HEADER_CLIENT,
  HEADER_CONSENT,
  HEADER_SESSION,
  OUTCOME,
  TagStripper,
  extractExport,
  formatTag,
  isFeedbackChoice,
  type ApiError,
  type ChatRequest,
  type ContentPart,
  type CounterEvent,
  type ErrorCode,
  type EventTag,
  type FeedbackChoiceEntry,
  type Status,
  type TagEvent,
  type WireMessage,
} from '@jobstead/shared';
import { DEFAULT_EXPORT_MAX_TOKENS, allowedOrigins, limits, sharedAvailable, type Env, type Limits } from './config';
import { allowanceNote, buildSystem, exportInstruction } from './guard';
import { getJobsteadFile, getVersions } from './jobstead';
import { hmac, randomId, sign, verify } from './crypto';
import { ProviderError, listModels, safeBaseUrl, streamChat, type PreProviderTarget, type StreamEnd } from './provider';
import { latestApplicant, roleValues, scanHistory, toCounterEvents } from './events';
import type { BrowserUse, LimitSpec, Usage } from './limits-do';

export { LimitsDO } from './limits-do';
export { CountersDO } from './counters-do';

type C = Context<{ Bindings: Env }>;

const app = new Hono<{ Bindings: Env }>();

// ---------------------------------------------------------------- CORS ----
// Strict allowlist. A request from any other origin (or with no Origin at
// all, e.g. curl) is refused before any work is done.
const ALLOW_HEADERS = ['Content-Type', HEADER_CLIENT, HEADER_SESSION, HEADER_CONSENT, HEADER_BYOK_KEY, HEADER_BYOK_BASE].join(', ');

app.use('*', async (c, next) => {
  const origin = c.req.header('Origin')?.replace(/\/$/, '');
  const ok = !!origin && allowedOrigins(c.env).includes(origin);
  if (!ok) return c.json<ApiError>({ code: 'origin_not_allowed', message: 'Origin not allowed.' }, 403);
  const cors = {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': ALLOW_HEADERS,
    'Access-Control-Max-Age': '600',
    Vary: 'Origin',
  };
  if (c.req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  await next();
  for (const [k, v] of Object.entries(cors)) c.res.headers.set(k, v);
  c.res.headers.set('Cache-Control', 'no-store');
});

const fail = (c: C, code: ErrorCode, message: string, http: number, status?: Status) =>
  c.json<ApiError>({ code, message, ...(status ? { status } : {}) }, http as 400);

// ------------------------------------------------------------ identity ----
/**
 * Rate-limit keying (brief §5). Signals: IP + coarse country (network key) and
 * the browser's random id (browser key; per-tab session id as fallback).
 * These are FRICTION, not security: all are bypassable (new network, cleared
 * storage). They are used here, in memory, only to compute one-way HMACs that
 * include the window index, and are never written anywhere.
 */
async function ident(c: C) {
  const env = c.env;
  const lim = limits(env);
  const secret = env.RL_SECRET;
  if (!secret) throw new Error('RL_SECRET not configured');
  const winMs = lim.windowHours * 3_600_000;
  const now = Date.now();
  const window = Math.floor(now / winMs);
  const windowEndsAt = (window + 1) * winMs;
  const ip = c.req.header('CF-Connecting-IP') ?? 'no-ip';
  const country = (c.req.raw as unknown as { cf?: { country?: string } }).cf?.country ?? 'XX';
  const idHeader = (h: string) => (c.req.header(h) ?? '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64);
  const browser = idHeader(HEADER_CLIENT) || idHeader(HEADER_SESSION) || 'anon';
  const net = await hmac(secret, `net|${ip}|${country}|${window}`);
  const b = (await hmac(secret, `b|${browser}|${window}`)).slice(0, 32);
  const stub = env.LIMITS.get(env.LIMITS.idFromName(`net:${net}`));
  const day = Math.floor(now / 86_400_000);
  const global = env.LIMITS.get(env.LIMITS.idFromName(`global:${day}`));
  return { lim, stub, b, window, windowEndsAt, global, dayEndsAt: (day + 1) * 86_400_000 };
}

const spec = (l: Limits): LimitSpec => ({
  messages: l.messages,
  resumes: l.resumes,
  resumeRevisions: l.resumeRevisions,
  covers: l.covers,
  coverRevisions: l.coverRevisions,
  networkMultiplier: l.networkMultiplier,
  scope: l.scope,
});

async function buildStatus(
  c: C,
  id: Awaited<ReturnType<typeof ident>>,
  use: BrowserUse,
  mode: 'shared' | 'byok' = 'shared',
): Promise<Status> {
  const l = id.lim;
  const [count, versions] = await Promise.all([id.global.peekGlobal().catch(() => 0), getVersions(c.env)]);
  const perMsg = l.scope === 'per_message';
  const paused = count >= l.globalDailyCap;
  return {
    mode,
    shared_available: sharedAvailable(c.env),
    allowance_scope: l.scope,
    window_hours: l.windowHours,
    window_ends_at: new Date(id.windowEndsAt).toISOString(),
    touched: use.messages > 0 || use.post_limit_download_used,
    messages: { limit: l.messages, used: Math.min(use.messages, l.messages) },
    resume: {
      limit: l.resumes,
      used: perMsg ? 0 : Math.min(use.resume, l.resumes),
      revisions_limit: l.resumeRevisions,
      revisions_used: perMsg ? 0 : Math.min(use.resume_rev, l.resumeRevisions),
    },
    cover_letter: {
      limit: l.covers,
      used: perMsg ? 0 : Math.min(use.cover, l.covers),
      revisions_limit: l.coverRevisions,
      revisions_used: perMsg ? 0 : Math.min(use.cover_rev, l.coverRevisions),
    },
    post_limit_download_used: use.post_limit_download_used,
    paused,
    ...(paused ? { paused_until: new Date(id.dayEndsAt).toISOString() } : {}),
    versions: versions.map((v, i) => ({ tag: v.tag, latest: i === 0 })),
  };
}

// -------------------------------------------------------------- status ----
app.get('/v1/status', async (c) => {
  const id = await ident(c);
  const use = await id.stub.status(id.b, id.window, id.windowEndsAt);
  return c.json(await buildStatus(c, id, use));
});

// -------------------------------------------------------------- models ----
app.post('/v1/models', async (c) => {
  if (c.req.header(HEADER_CONSENT) !== CONSENT_VERSION) return fail(c, 'consent_required', 'Consent required.', 428);
  const base = safeBaseUrl(c.req.header(HEADER_BYOK_BASE));
  const hasKey = !!c.req.header(HEADER_BYOK_KEY);
  if (!base || !hasKey) return fail(c, 'byok_invalid', 'Enter a public https base URL and a key.', 400);
  try {
    // The key is used for this one call and then dropped.
    return c.json({ models: await listModels(base, c.req.header(HEADER_BYOK_KEY)!) });
  } catch (e) {
    if (e instanceof ProviderError && e.kind === 'auth') return fail(c, 'byok_invalid', 'The endpoint rejected this key.', 401);
    return c.json({ models: null });
  }
});

// ---------------------------------------------------------------- chat ----
const MAX_BODY = 12 * 1024 * 1024;
const MAX_MESSAGES = 200;

function validMessages(raw: unknown): WireMessage[] | null {
  if (!Array.isArray(raw) || !raw.length || raw.length > MAX_MESSAGES) return null;
  const out: WireMessage[] = [];
  for (const m of raw as Array<Record<string, unknown>>) {
    if (m?.role !== 'user' && m?.role !== 'assistant') return null;
    if (typeof m.content === 'string') {
      out.push({ role: m.role, content: m.content });
      continue;
    }
    if (!Array.isArray(m.content) || m.role !== 'user') return null;
    const parts: ContentPart[] = [];
    for (const p of m.content as Array<Record<string, unknown>>) {
      if (p?.type === 'text' && typeof p.text === 'string') parts.push({ type: 'text', text: p.text });
      else if (
        p?.type === 'image_url' &&
        typeof (p.image_url as { url?: unknown })?.url === 'string' &&
        /^data:image\/(png|jpeg|webp|gif);base64,/.test((p.image_url as { url: string }).url)
      ) {
        parts.push({ type: 'image_url', image_url: { url: (p.image_url as { url: string }).url } });
      } else return null;
    }
    out.push({ role: 'user', content: parts });
  }
  return out;
}

app.post('/v1/chat', async (c) => {
  const env = c.env;
  if (Number(c.req.header('Content-Length') ?? 0) > MAX_BODY) return fail(c, 'bad_request', 'Request too large.', 413);
  if (c.req.header(HEADER_CONSENT) !== CONSENT_VERSION) return fail(c, 'consent_required', 'Consent required.', 428);

  let body: ChatRequest;
  try {
    body = await c.req.json<ChatRequest>();
  } catch {
    return fail(c, 'bad_request', 'Invalid JSON.', 400);
  }
  const mode = body.mode === 'export' ? 'export' : 'chat';
  const requestId = typeof body.request_id === 'string' ? body.request_id.slice(0, 64) : '';
  const messages = validMessages(body.messages);
  if (!requestId || !messages) return fail(c, 'bad_request', 'Invalid request.', 400);
  if (mode === 'chat' && messages[messages.length - 1].role !== 'user') return fail(c, 'bad_request', 'Last message must be the user’s.', 400);

  // ---- which key ----
  const byok = !!c.req.header(HEADER_BYOK_KEY);

  let preTarget: PreProviderTarget;
  if (byok) {
    const base = safeBaseUrl(c.req.header(HEADER_BYOK_BASE));
    const model = typeof body.model === 'string' ? body.model.trim().slice(0, 200) : '';
    if (!base || !model) return fail(c, 'byok_invalid', 'Base URL and model are required.', 400);
    // BYOK: taken from THIS request, used for THIS request's single upstream call.
    preTarget = { baseUrl: base, model };
  } else {
    if (!sharedAvailable(env)) return fail(c, 'shared_unavailable', 'The free trial is not configured. Use your own key.', 503);
    preTarget = {
      baseUrl: env.SHARED_BASE_URL!.replace(/\/+$/, ''),
      model: env.SHARED_MODEL!,
      // An export rewrites the whole Jobstead.md (~13k tokens), so it gets its own cap.
      maxTokens:
        mode === 'export' ? Number(env.SHARED_EXPORT_MAX_TOKENS) || DEFAULT_EXPORT_MAX_TOKENS : Number(env.SHARED_MAX_TOKENS) || undefined,
    };
  }

  // ---- limits (enforced here, never by the browser) ----
  const id = await ident(c);
  const begun = await id.stub.begin({
    b: id.b,
    window: id.window,
    windowEndsAt: id.windowEndsAt,
    requestId,
    mode,
    byok,
    spec: spec(id.lim),
  });
  if (!begun.ok) {
    const status = await buildStatus(c, id, begun.use);
    return begun.reason === 'download_used'
      ? fail(c, 'download_used', 'The one download after the limit has been used.', 429, status)
      : fail(c, 'rate_limited', 'Free trial limit reached.', 429, status);
  }
  const release = () => id.stub.release({ requestId, window: id.window, windowEndsAt: id.windowEndsAt }).catch(() => {});

  // Global cap: shared key only, chat AND export (the download respects it).
  if (!byok && !(await id.global.takeGlobal(id.lim.globalDailyCap, id.dayEndsAt))) {
    await release();
    return fail(c, 'trial_paused', 'The free trial is paused for everyone.', 429, await buildStatus(c, id, begun.use));
  }

  const file = await getJobsteadFile(env, body.version);
  if (!file) {
    await release();
    return fail(c, 'file_unavailable', 'Jobstead.md is unavailable right now.', 503);
  }

  // ---- context assembly: guard -> file -> notes, then conversation ----
  const today = new Date().toISOString().slice(0, 10);
  const lim = id.lim;
  const u = begun.use;
  const system = buildSystem(file, {
    today,
    path: byok ? 'byok' : 'shared',
    allowance: byok
      ? undefined
      : allowanceNote({
          scope: lim.scope,
          resumeLeft: Math.max(0, lim.resumes - u.resume),
          resumeRevLeft: Math.max(0, lim.resumeRevisions - u.resume_rev),
          coverLeft: Math.max(0, lim.covers - u.cover),
          coverRevLeft: Math.max(0, lim.coverRevisions - u.cover_rev),
        }),
  });
  const choices = Array.isArray(body.choices) ? (body.choices.slice(0, 100) as FeedbackChoiceEntry[]) : [];
  const upstream: unknown[] = [{ role: 'system', content: system }, ...messages];
  if (mode === 'export') upstream.push({ role: 'user', content: exportInstruction(today, sanitizeChoices(choices)) });

  // ---- open the provider stream before answering, so failures get a clean status ----
  const abort = new AbortController();
  const gen = streamChat({ ...preTarget, apiKey: byok ? c.req.header(HEADER_BYOK_KEY)! : env.SHARED_API_KEY! }, upstream, abort.signal);
  let first: IteratorResult<string, StreamEnd>;
  try {
    first = await gen.next();
  } catch (e) {
    await release();
    if (e instanceof ProviderError && e.kind === 'auth' && byok) return fail(c, 'byok_invalid', 'Your endpoint rejected this key.', 401);
    return fail(c, 'provider_error', "The AI provider didn't respond.", 502);
  }

  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  const enc = new TextEncoder();
  let clientGone = false;
  const send = async (event: string, data: unknown) => {
    if (clientGone) return;
    try {
      await writer.write(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
    } catch {
      clientGone = true;
      abort.abort();
    }
  };

  const pump = async () => {
    const stripper = new TagStripper();
    const tags: EventTag[] = [];
    // Held in memory only for this request (export detection). Never stored.
    let full = '';
    let finished = false;
    let truncated = false;
    await send('meta', { version: file.tag, commit: file.sha, latest: file.latest });

    const handle = async (delta: string) => {
      if (mode === 'export') full += delta;
      const text = stripper.push(delta);
      if (text) await send('text', { t: text });
      for (const t of stripper.drain()) {
        tags.push(t);
        if (mode === 'chat') await send('tag', await tagEvent(env.RL_SECRET!, t, messages, tags));
      }
    };

    try {
      let r = first;
      while (!r.done && !clientGone) {
        await handle(r.value);
        r = await gen.next();
      }
      if (r.done) ({ finished, truncated } = r.value);
    } catch {
      finished = false;
    }
    const rest = stripper.flush();
    if (rest) await send('text', { t: rest });

    const exported = mode === 'export' ? extractExport(full) : null;
    const ok = finished && !clientGone && (mode === 'chat' || !!exported);
    if (!ok) {
      await release();
      const partial = mode === 'export' && full.includes(EXPORT_BEGIN);
      await send('error', {
        code: 'provider_error',
        message:
          mode === 'export' && truncated
            ? 'Your file was longer than the reply limit, so it was cut off.'
            : partial || mode === 'chat'
              ? 'Connection lost before the reply finished.'
              : "The AI provider didn't return a file.",
        dropped: true,
      });
      await writer.close().catch(() => {});
      return;
    }

    // ---- completed: charge the allowance and count events (once per request id) ----
    let use: BrowserUse | null = begun.use;
    if (!begun.duplicate) {
      const usage: Usage = {
        resume: tags.filter((t) => t.event === 'resume_generated' && !t.revision && !t.resolves).length,
        resume_rev: tags.filter((t) => t.event === 'resume_generated' && t.revision).length,
        cover: tags.filter((t) => t.event === 'cover_letter_generated' && !t.revision && !t.resolves).length,
        cover_rev: tags.filter((t) => t.event === 'cover_letter_generated' && t.revision).length,
      };
      use = (await id.stub.commit({ requestId, window: id.window, windowEndsAt: id.windowEndsAt, usage }).catch(() => null)) ?? use;
      const events: CounterEvent[] =
        mode === 'chat'
          ? toCounterEvents(tags, scanHistory(messages))
          : [{ outcome: 'file_downloaded', values: latestApplicant(messages) }];
      if (events.length) {
        await env.COUNTERS.get(env.COUNTERS.idFromName('global'))
          .apply(events)
          .catch(() => {}); // a counter hiccup never breaks a reply
      }
    }
    await send('status', await buildStatus(c, id, use, byok ? 'byok' : 'shared').catch(() => null));
    // A reply cut off at the length limit still completed and is charged
    // like any other; the browser shows a notice under it.
    await send('done', { truncated });
    await writer.close().catch(() => {});
  };

  c.executionCtx.waitUntil(pump());
  return new Response(readable, {
    headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' },
  });
});

function sanitizeChoices(list: FeedbackChoiceEntry[]): FeedbackChoiceEntry[] {
  const s = (v: unknown) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f]/g, ' ').slice(0, 200) : undefined);
  return list
    .filter((x) => x && isFeedbackChoice(x.choice))
    .map((x) => ({ role: s(x.role) ?? '?', company: s(x.company), title: s(x.title), choice: x.choice }));
}

// ------------------------------------------------------------ feedback ----
interface FeedbackToken {
  r: string; // role id
  v: Partial<Record<string, string>>; // coarse dimension values only
  n: string; // nonce
  e: number; // expiry (ms)
}

const FEEDBACK_TTL = 7 * 24 * 3_600_000;

/** Build the browser-facing event for a stripped tag (+ feedback token where due). */
async function tagEvent(secret: string, t: EventTag, history: WireMessage[], soFar: EventTag[]): Promise<TagEvent> {
  const ev: TagEvent = {
    event: t.event,
    role: t.role,
    company: t.company,
    title: t.title,
    url: t.url,
    revision: t.revision,
    raw: formatTag(t),
  };
  // Buttons show for skip_recommended or a (non-revision) resume. A resolution
  // of either re-issues the token with better values.
  if ((t.event === OUTCOME.skip_recommended || t.event === OUTCOME.resume_generated) && !t.revision) {
    const payload: FeedbackToken = { r: t.role ?? '-', v: roleValues(history, soFar, t.role), n: randomId(), e: Date.now() + FEEDBACK_TTL };
    ev.feedback_token = await sign(secret, payload);
  }
  return ev;
}

app.post('/v1/feedback', async (c) => {
  if (c.req.header(HEADER_CONSENT) !== CONSENT_VERSION) return fail(c, 'consent_required', 'Consent required.', 428);
  let body: { token?: string; choice?: string };
  try {
    body = await c.req.json();
  } catch {
    return fail(c, 'bad_request', 'Invalid JSON.', 400);
  }
  const choice = isFeedbackChoice(body.choice) ? body.choice : null;
  const p = body.token && choice ? await verify<FeedbackToken>(c.env.RL_SECRET!, body.token) : null;
  if (!p || !choice || p.e < Date.now()) return fail(c, 'bad_request', 'Invalid or expired choice.', 400);
  // Single use: one choice per role-event, no AI call, no message used.
  const nonces = c.env.LIMITS.get(c.env.LIMITS.idFromName(`fb:${p.n.slice(0, 2)}`));
  if (!(await nonces.useNonce(p.n, p.e))) return c.json({ ok: true, already: true });
  await c.env.COUNTERS.get(c.env.COUNTERS.idFromName('global'))
    .apply([{ outcome: choice, values: p.v }])
    .catch(() => {});
  return c.json({ ok: true });
});

app.notFound((c) => fail(c, 'bad_request', 'Not found.', 404));
app.onError((_e, c) => fail(c, 'internal', 'Something went wrong.', 500)); // error detail deliberately not logged

export default app;
