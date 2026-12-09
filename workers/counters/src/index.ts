/**
 * Jobstead Counters-read Worker (brief §1, §6.7).
 *
 * Read-only and isolated from the AI proxy: a spike in page-load reads can't
 * touch the proxy's limits or CPU. It never writes counters.
 *
 *   cron (every 20 min)  CountersDO.snapshot()  ->  KV `counters:snapshot` (raw counts)
 *   GET /v1/counters     Cache API  ->  KV snapshot  ->  deriveCounters()  ->  JSON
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
}

const SNAPSHOT_KEY = 'counters:snapshot';

async function refresh(env: Env): Promise<RawSnapshot> {
  const stub = env.COUNTERS.get(env.COUNTERS.idFromName('global')) as unknown as CountersStub;
  const snap = await stub.snapshot();
  await env.JOBSTEAD_KV.put(SNAPSHOT_KEY, JSON.stringify(snap));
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
    if (!raw) raw = await refresh(env).catch(() => null); // first run, before the cron has fired
    if (!raw) return Response.json({ error: 'unavailable' }, { status: 503, headers: cors });

    const body = JSON.stringify(deriveCounters(raw, Number(env.DISPLAY_THRESHOLD) || 0));
    const res = new Response(body, {
      headers: { 'Content-Type': 'application/json', 'Cache-Control': `public, max-age=${ttl}` },
    });
    ctx.waitUntil(cache.put(cacheKey, res.clone()));
    for (const [k, v] of Object.entries(cors)) res.headers.set(k, v);
    return res;
  },

  async scheduled(_c: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(refresh(env));
  },
};
