/**
 * Jobstead.md source and versioning (brief §3).
 *
 * 1. Fetch only version METADATA from GitHub (tags -> commit hash). This is
 *    cached for a few minutes (memory + Cache API) so we stay well inside
 *    GitHub's unauthenticated API limit.
 * 2. Resolve the requested tag (default: latest) to its commit hash.
 * 3. Look the body up in KV under `file:<tag>:<sha>`. Because the key carries
 *    the hash, a re-tag / force-push produces a different key: the stale body
 *    is simply never matched again.
 * 4. On a miss, fetch the body pinned BY HASH (never by tag name), store it,
 *    and record it as the last-known-good copy for that tag.
 * 5. If GitHub can't be reached, serve the last-known-good copy instead of
 *    failing. KV writes happen only on a miss, so the free-tier write budget
 *    is spent once per release, not per request.
 */
import { repo, type Env } from './config';

export interface VersionInfo {
  tag: string;
  sha: string;
}
export interface ResolvedFile extends VersionInfo {
  body: string;
  latest: boolean;
}

const META_TTL_S = 300;
let mem: { at: number; list: VersionInfo[] } | null = null;

const gh = (env: Env, accept = 'application/vnd.github+json'): HeadersInit => ({
  Accept: accept,
  'User-Agent': 'jobstead-web-proxy',
  ...(env.GITHUB_TOKEN ? { Authorization: `Bearer ${env.GITHUB_TOKEN}` } : {}),
});

const isVersionTag = (t: string) => /^v?\d+(\.\d+){0,3}$/.test(t);
const cmp = (a: string, b: string) => {
  const pa = a.replace(/^v/, '').split('.').map(Number);
  const pb = b.replace(/^v/, '').split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pb[i] ?? 0) - (pa[i] ?? 0);
    if (d) return d;
  }
  return 0;
};

async function fetchVersionsLive(env: Env): Promise<VersionInfo[]> {
  const { repo: r, branch } = repo(env);
  const res = await fetch(`https://api.github.com/repos/${r}/tags?per_page=100`, { headers: gh(env) });
  if (!res.ok) throw new Error(`tags ${res.status}`);
  const tags = (await res.json()) as Array<{ name: string; commit: { sha: string } }>;
  const list = tags
    .filter((t) => isVersionTag(t.name) && /^[0-9a-f]{40}$/.test(t.commit?.sha ?? ''))
    .map((t) => ({ tag: t.name, sha: t.commit.sha }))
    .sort((a, b) => cmp(a.tag, b.tag));
  if (list.length) return list;
  // No released tags: fall back to the configured branch head, pinned by hash.
  const head = await fetch(`https://api.github.com/repos/${r}/commits/${encodeURIComponent(branch)}`, {
    headers: gh(env, 'application/vnd.github.sha'),
  });
  if (!head.ok) throw new Error(`branch ${head.status}`);
  const sha = (await head.text()).trim();
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error('branch sha');
  return [{ tag: branch, sha }];
}

/** Version list, newest first. Never throws if any copy was ever cached. */
export async function getVersions(env: Env): Promise<VersionInfo[]> {
  if (mem && Date.now() - mem.at < META_TTL_S * 1000) return mem.list;
  const cacheKey = new Request(`https://jobstead-proxy.internal/versions/${repo(env).repo}`);
  const cache = (globalThis as unknown as { caches?: { default: Cache } }).caches?.default;
  const hit = await cache?.match(cacheKey).catch(() => undefined);
  if (hit) {
    const list = (await hit.json()) as VersionInfo[];
    mem = { at: Date.now(), list };
    return list;
  }
  try {
    const list = await fetchVersionsLive(env);
    mem = { at: Date.now(), list };
    await cache
      ?.put(cacheKey, new Response(JSON.stringify(list), { headers: { 'Cache-Control': `max-age=${META_TTL_S}` } }))
      .catch(() => {});
    // Persist as last-known-good only when it actually changed (saves KV writes).
    const prev = await env.JOBSTEAD_KV.get('versions:lkg').catch(() => null);
    const next = JSON.stringify(list);
    if (prev !== next) await env.JOBSTEAD_KV.put('versions:lkg', next).catch(() => {});
    return list;
  } catch {
    const lkg = await env.JOBSTEAD_KV.get<VersionInfo[]>('versions:lkg', 'json').catch(() => null);
    if (lkg?.length) {
      mem = { at: Date.now() - (META_TTL_S - 30) * 1000, list: lkg }; // retry GitHub in ~30s
      return lkg;
    }
    return [];
  }
}

/** Resolve the requested version and return its body (cached by tag + hash). */
export async function getJobsteadFile(env: Env, requested?: string): Promise<ResolvedFile | null> {
  const { repo: r, path } = repo(env);
  const versions = await getVersions(env);
  const pick = versions.find((v) => v.tag === requested) ?? versions[0];

  if (pick) {
    const latest = pick === versions[0];
    const key = `file:${pick.tag}:${pick.sha}`;
    const cached = await env.JOBSTEAD_KV.get(key, { cacheTtl: 3600 }).catch(() => null);
    if (cached) return { ...pick, body: cached, latest };
    try {
      const res = await fetch(`https://raw.githubusercontent.com/${r}/${pick.sha}/${path}`, {
        headers: { 'User-Agent': 'jobstead-web-proxy' },
      });
      if (!res.ok) throw new Error(`raw ${res.status}`);
      const body = await res.text();
      if (!body.includes('Jobstead')) throw new Error('unexpected body');
      await env.JOBSTEAD_KV.put(key, body).catch(() => {});
      const lkg = JSON.stringify({ ...pick, body });
      await env.JOBSTEAD_KV.put(`file:lkg:${pick.tag}`, lkg).catch(() => {});
      if (latest) await env.JOBSTEAD_KV.put('file:lkg:latest', lkg).catch(() => {});
      return { ...pick, body, latest };
    } catch {
      /* fall through to last-known-good */
    }
  }

  // GitHub unreachable or empty: last-known-good for that tag, then for latest.
  for (const k of [`file:lkg:${requested ?? 'latest'}`, 'file:lkg:latest']) {
    const lkg = await env.JOBSTEAD_KV.get<ResolvedFile>(k, 'json').catch(() => null);
    if (lkg?.body) return { ...lkg, latest: k.endsWith('latest') };
  }
  return null;
}
