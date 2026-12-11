/**
 * Jobstead Counters-read Worker (brief §1, §6.7).
 *
 * Read-only and isolated from the AI proxy: a spike in page-load reads can't
 * touch the proxy's limits or CPU. It never writes counters.
 *
 *   GET /v1/counters  Cache API  ->  KV `counters:snapshot` (raw counts)  ->  deriveCounters()  ->  JSON
 *
 * There is no cron. A read that finds the snapshot missing or older than
 * SNAPSHOT_MAX_AGE_SECONDS takes a fresh one from CountersDO.snapshot() and
 * writes it back to KV in the background, so an idle site makes no DO calls
 * or KV writes at all.
 *
 * Derived numbers are computed on read by the single shared helper
 * (shared/counters.ts `deriveCounters`) and are never stored.
 */
import { deriveCounters, type RawSnapshot } from '@jobstead/shared';

interface CountersStub {
  snapshot(): Promise<RawSnapshot>;
}

interface Env {
  JOBSTEAD_KV: KVNamespace;
  COUNTERS: DurableObjectNamespace;
  COUNTERS_ALLOWED_ORIGINS?: string;
  DISPLAY_THRESHOLD?: string;
  READ_CACHE_SECONDS?: string;
  SNAPSHOT_MAX_AGE_SECONDS?: string;
}

const SNAPSHOT_KEY = 'counters:snapshot';
const DEFAULT_SNAPSHOT_MAX_AGE_SECONDS = 1200; // 20 min

/** True when there is no snapshot yet, or it is older than the allowed age. */
function isStale(raw: RawSnapshot | null, maxAgeSeconds: number): boolean {
  const at = raw ? Date.parse(raw.generated_at) : NaN;
  return !Number.isFinite(at) || Date.now() - at > maxAgeSeconds * 1000;
}

/** Take a fresh snapshot; the KV write runs in the background so the reader doesn't wait on it. */
async function refresh(env: Env, ctx: ExecutionContext): Promise<RawSnapshot> {
  const stub = env.COUNTERS.get(env.COUNTERS.idFromName('global')) as unknown as CountersStub;
  const snap = await stub.snapshot();
  ctx.waitUntil(env.JOBSTEAD_KV.put(SNAPSHOT_KEY, JSON.stringify(snap)).catch(() => {}));
  return snap;
}

function corsFor(env: Env, origin: string | null): Record<string, string> {
  const allowed = (env.COUNTERS_ALLOWED_ORIGINS ?? '*').split(',').map((s) => s.trim());
  if (allowed.includes('*')) return { 'Access-Control-Allow-Origin': '*' };
  if (origin && allowed.includes(origin)) return { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' };
  return {};
}

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);
    const cors = corsFor(env, req.headers.get('Origin'));
    if (req.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: { ...cors, 'Access-Control-Allow-Methods': 'GET, OPTIONS', 'Access-Control-Max-Age': '86400' } });
    }
    if (req.method !== 'GET' || url.pathname !== '/v1/counters') return new Response('Not found', { status: 404, headers: cors });

    const ttl = Number(env.READ_CACHE_SECONDS) || 120;
    const cacheKey = new Request(`${url.origin}/v1/counters`);
    const cache = caches.default;
    const hit = await cache.match(cacheKey);
    if (hit) {
      const r = new Response(hit.body, hit);
      for (const [k, v] of Object.entries(cors)) r.headers.set(k, v);
      return r;
    }

    let raw = await env.JOBSTEAD_KV.get<RawSnapshot>(SNAPSHOT_KEY, 'json').catch(() => null);
    // Missing or stale: refresh now, and fall back to the old snapshot if that
    // fails. The edge cache above keeps this to one refresh per cache window.
    if (isStale(raw, Number(env.SNAPSHOT_MAX_AGE_SECONDS) || DEFAULT_SNAPSHOT_MAX_AGE_SECONDS)) {
      raw = (await refresh(env, ctx).catch(() => null)) ?? raw;
    }
    if (!raw) return Response.json({ error: 'unavailable' }, { status: 503, headers: cors });

    const body = JSON.stringify(deriveCounters(raw, Number(env.DISPLAY_THRESHOLD) || 0));
    const res = new Response(body, {
      headers: { 'Content-Type': 'application/json', 'Cache-Control': `public, max-age=${ttl}` },
    });
    ctx.waitUntil(cache.put(cacheKey, res.clone()));
    for (const [k, v] of Object.entries(cors)) res.headers.set(k, v);
    return res;
  },
};
