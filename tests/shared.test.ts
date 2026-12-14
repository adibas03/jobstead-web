import { describe, expect, it } from 'vitest';
import {
  deriveCounters,
  expandNewEvent,
  expandResolution,
  extractTags,
  TagStripper,
  extractExport,
  EXPORT_BEGIN,
  EXPORT_END,
  type RawSnapshot,
} from '../shared/src';
import { scanHistory, toCounterEvents } from '../workers/proxy/src/events';

const snap = (counts: RawSnapshot['counts']): RawSnapshot => ({ schema: 1, generated_at: 'x', counts });

describe('deriveCounters (read-time clamp)', () => {
  it('sums real buckets plus genuine unknown', () => {
    const d = deriveCounters(
      snap({
        by_applicant_country: { NGA: { reviewed: 3 }, USA: { reviewed: 2 }, unknown: { reviewed: 4 }, unknown_resolved: { reviewed: 1 } },
      }),
    );
    // 3 + 2 real (1 of them came from a resolution) + (4 - 1) genuine unknown = 8
    expect(d.totals.reviewed).toBe(8);
    expect(d.dimensions.by_applicant_country.genuine_unknown.reviewed).toBe(3);
  });

  it('never goes negative or inflates when resolved > unknown', () => {
    const d = deriveCounters(
      snap({ by_applicant_country: { NGA: { reviewed: 1 }, unknown: { reviewed: 1 }, unknown_resolved: { reviewed: 5 } } }),
    );
    expect(d.dimensions.by_applicant_country.genuine_unknown.reviewed).toBeUndefined();
    expect(d.totals.reviewed).toBe(1);
  });

  it('threshold hides small buckets but keeps totals true', () => {
    const d = deriveCounters(snap({ by_applicant_country: { NGA: { reviewed: 1 }, USA: { reviewed: 9 } } }), 5);
    expect(Object.keys(d.dimensions.by_applicant_country.buckets)).toEqual(['USA']);
    expect(d.totals.reviewed).toBe(10);
  });

  it('handles empty / missing data', () => {
    expect(deriveCounters(null).totals.reviewed).toBe(0);
  });
});

describe('event expansion', () => {
  it('a new event touches exactly one bucket per dimension, unknown when unclassifiable', () => {
    const ops = expandNewEvent({ outcome: 'reviewed', values: { applicant_country: 'nga', applicant_level: 'Wizard' } });
    expect(ops).toEqual([
      { dim: 'applicant_country', bucket: 'NGA', outcome: 'reviewed' },
      { dim: 'applicant_level', bucket: 'unknown', outcome: 'reviewed' },
      { dim: 'job_country', bucket: 'unknown', outcome: 'reviewed' },
    ]);
  });
  it('a resolution expands into the pair for each resolved dimension only', () => {
    const pairs = expandResolution({ outcome: 'reviewed', values: { applicant_country: 'NGA' }, resolves: ['applicant_country'] });
    expect(pairs).toEqual([
      {
        real: { dim: 'applicant_country', bucket: 'NGA', outcome: 'reviewed' },
        resolved: { dim: 'applicant_country', bucket: 'unknown_resolved', outcome: 'reviewed' },
      },
    ]);
  });
});

describe('tags', () => {
  it('strips tags split across chunks and keeps text', () => {
    const s = new TagStripper();
    let out = '';
    for (const ch of ['Hello <', '!-- event:reviewed;role:r1;', 'applicant_country:NGA;url:https://x.io/a?b=1 --', '> world']) out += s.push(ch);
    out += s.flush();
    expect(out).toBe('Hello  world');
    const [t] = s.drain();
    expect(t.event).toBe('reviewed');
    expect(t.values.applicant_country).toBe('NGA');
    expect(t.url).toBe('https://x.io/a?b=1');
  });
  it('removes non-event comments and ignores unknown events', () => {
    const r = extractTags('a<!-- hi -->b<!--event:applied;role:r1-->c');
    expect(r.text).toBe('abc');
    expect(r.tags).toEqual([]); // applied only comes from the buttons
  });
  it('keeps a lone < as text', () => {
    const s = new TagStripper();
    expect(s.push('1 < 2') + s.flush()).toBe('1 < 2');
  });
});

describe('history dedupe and resolution filtering', () => {
  const hist = [
    { role: 'user' as const, content: 'posting' },
    { role: 'assistant' as const, content: 'ok <!--event:reviewed;role:r1;applicant_country:unknown;job_country:DEU-->' },
  ];
  it('drops a repeated event for the same role', () => {
    const { tags } = extractTags('<!--event:reviewed;role:r1;applicant_country:NGA-->');
    expect(toCounterEvents(tags, scanHistory(hist))).toEqual([]);
  });
  it('accepts a resolution only for dimensions that were unknown, once', () => {
    const { tags } = extractTags(
      '<!--event:reviewed;role:r1;applicant_country:NGA;job_country:FRA;resolved_from_unknown:true-->' +
        '<!--event:reviewed;role:r1;applicant_country:NGA;resolved_from_unknown:applicant_country-->',
    );
    const ev = toCounterEvents(tags, scanHistory(hist));
    expect(ev).toHaveLength(1);
    expect(ev[0].resolves).toEqual(['applicant_country']); // job_country was never unknown
  });
  it('ignores a resolution with nothing to resolve', () => {
    const { tags } = extractTags('<!--event:skip_recommended;role:r9;applicant_country:NGA;resolved_from_unknown:true-->');
    expect(toCounterEvents(tags, scanHistory(hist))).toEqual([]);
  });
  it('revisions never count', () => {
    const { tags } = extractTags('<!--event:resume_generated;role:r1;revision:true-->');
    expect(toCounterEvents(tags, scanHistory(hist))).toEqual([]);
  });
});

describe('extractExport', () => {
  it('pulls the file between markers and strips a fence', () => {
    const body = '# Jobstead\n' + 'x'.repeat(300);
    expect(extractExport(`${EXPORT_BEGIN}\n\`\`\`markdown\n${body}\n\`\`\`\n${EXPORT_END}\nSaved.`)).toBe(body + '\n');
    expect(extractExport('no markers')).toBeNull();
  });
});

describe('splitDocs', async () => {
  const { splitDocs, docBegin, DOC_END } = await import('../shared/src/api');
  it('separates a document from the notes around it', () => {
    const parts = splitDocs(`Here it is.\n${docBegin('resume')}\n# Jane\n\n- did things\n${DOC_END}\nBefore you submit: check dates.`);
    expect(parts).toEqual([
      { type: 'text', text: 'Here it is.\n' },
      { type: 'doc', kind: 'resume', text: '# Jane\n\n- did things', closed: true },
      { type: 'text', text: '\nBefore you submit: check dates.' },
    ]);
  });
  it('handles two documents, a code fence and a missing end marker', () => {
    const parts = splitDocs(`${docBegin('resume')}\n\`\`\`markdown\nR\n\`\`\`\n${DOC_END}\n${docBegin('cover_letter')}\nDear team`);
    expect(parts).toEqual([
      { type: 'doc', kind: 'resume', text: 'R', closed: true },
      { type: 'doc', kind: 'cover_letter', text: 'Dear team', closed: false },
    ]);
  });
  it('hides a marker that has only partly streamed in', () => {
    expect(splitDocs('Intro\n<<<DOC_BEG')).toEqual([{ type: 'text', text: 'Intro\n' }]);
    expect(splitDocs(`${docBegin('resume')}\nBody\n<<<DOC_E`)).toEqual([{ type: 'doc', kind: 'resume', text: 'Body', closed: false }]);
  });
  it('leaves a reply without markers as one text part', () => {
    expect(splitDocs('Just advice.')).toEqual([{ type: 'text', text: 'Just advice.' }]);
  });
});

describe('guard prompt stays in step with the counter names', () => {
  it('documents every model outcome, dimension and level', async () => {
    const { GUARD } = await import('../workers/proxy/src/guard');
    const { MODEL_OUTCOMES, DIMENSIONS, LEVELS } = await import('../shared/src');
    for (const o of MODEL_OUTCOMES) expect(GUARD).toContain(`- ${o}:`);
    for (const d of DIMENSIONS) expect(GUARD).toContain(`- ${d}:`);
    for (const l of LEVELS) expect(GUARD).toContain(l);
  });
});

describe('PRIVACY.md stays in step with the counter names', () => {
  it('lists exactly the applicant levels that are counted', async () => {
    const { readFileSync } = await import('node:fs');
    const { LEVELS } = await import('../shared/src');
    const doc = readFileSync(new URL('../PRIVACY.md', import.meta.url), 'utf8');
    const line = doc.split('\n').find((l) => /^\s*- applicant level:/.test(l));
    expect(line, 'PRIVACY.md §4.1 has no "applicant level:" line').toBeDefined();
    const listed = [...line!.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
    expect(listed).toEqual([...LEVELS]);
  });
});

describe('provider request profiles', async () => {
  const { PROVIDERS, DEFAULT_HEADERS, DEFAULT_PATHS, ENDPOINT, ENDPOINTS, buildRequest } = await import('../workers/proxy/src/providers');
  type Endpoint = (typeof ENDPOINTS)[number];
  const body = (ep: Endpoint) => (ep === ENDPOINT.chat ? { model: 'm' } : undefined);
  /** Request headers as a plain object (Headers lower-cases names). */
  const headersOf = (r: Request) => Object.fromEntries(r.headers);
  const lower = (h: Record<string, string> = {}) => Object.fromEntries(Object.entries(h).map(([k, v]) => [k.toLowerCase(), v]));
  /** Every header name any provider adds, on any endpoint. */
  const providerHeaderNames = new Set(
    PROVIDERS.flatMap((p) => Object.values(p.headers ?? {}).flatMap((h) => Object.keys(h ?? {}).map((k) => k.toLowerCase()))),
  );

  for (const p of PROVIDERS) {
    for (const host of p.hosts) {
      const base = `https://${host}/v1`;
      for (const ep of ENDPOINTS) {
        it(`${p.name} (${host}) ${ep}: applies exactly its configured values`, () => {
          const r = buildRequest(ep, base, 'k', body(ep));
          const h = headersOf(r);
          expect(r.url).toBe(base + (p.paths?.[ep] ?? DEFAULT_PATHS[ep]));
          expect(r.method).toBe(body(ep) === undefined ? 'GET' : 'POST');
          expect(h).toMatchObject(lower({ ...DEFAULT_HEADERS[ep], ...p.headers?.[ep] }));
          expect(h).toMatchObject(lower(p.auth ? p.auth('k') : { Authorization: 'Bearer k' }));
          // Headers configured for another endpoint must not leak into this one.
          const own = new Set(Object.keys(lower({ ...DEFAULT_HEADERS[ep], ...p.headers?.[ep] })));
          for (const name of providerHeaderNames) if (!own.has(name)) expect(h).not.toHaveProperty(name);
        });
      }
    }
  }

  for (const base of ['https://openrouter.ai/api/v1', ...PROVIDERS.flatMap((p) => p.hosts.map((h) => `https://${h}.evil.example/v1`))]) {
    for (const ep of ENDPOINTS) {
      it(`unconfigured host ${new URL(base).hostname} ${ep}: plain default request`, () => {
        const r = buildRequest(ep, base, 'k', body(ep));
        expect(r.url).toBe(base + DEFAULT_PATHS[ep]);
        expect(headersOf(r)).toEqual(lower({ ...DEFAULT_HEADERS[ep], Authorization: 'Bearer k' }));
      });
    }
  }
});

describe('provider responses', () => {
  const GEMINI = 'https://generativelanguage.googleapis.com/v1beta/openai';
  const OTHER = 'https://example.com/v1';
  const badKey = () =>
    Response.json({ error: { code: 400, message: 'Please pass a valid API key', status: 'INVALID_ARGUMENT' } }, { status: 400 });
  const withFetch = async <T>(res: () => Response, f: () => Promise<T>): Promise<T> => {
    const real = globalThis.fetch;
    globalThis.fetch = async () => res();
    try {
      return await f();
    } finally {
      globalThis.fetch = real;
    }
  };
  const load = () => import('../workers/proxy/src/provider');

  it("treats a configured provider's key error as a rejected key", async () => {
    const { listModels, streamChat } = await load();
    await expect(withFetch(badKey, () => listModels(GEMINI, 'k'))).rejects.toMatchObject({ kind: 'auth', status: 400 });
    await expect(withFetch(badKey, () => streamChat({ baseUrl: GEMINI, apiKey: 'k', model: 'm' }, []).next())).rejects.toMatchObject({
      kind: 'auth',
    });
  });
  it('leaves the same 400 as a plain failure for other endpoints', async () => {
    const { listModels, streamChat } = await load();
    expect(await withFetch(badKey, () => listModels(OTHER, 'k'))).toBeNull();
    await expect(withFetch(badKey, () => streamChat({ baseUrl: OTHER, apiKey: 'k', model: 'm' }, []).next())).rejects.toMatchObject({
      kind: 'upstream',
    });
  });
  it('maps model-list ids to the names chat takes, only where configured', async () => {
    const { listModels } = await load();
    const list = () => Response.json({ data: [{ id: 'models/gemini-2.5-flash' }, { id: 'models/gemini-2.5-pro' }] });
    expect(await withFetch(list, () => listModels(GEMINI, 'k'))).toEqual(['gemini-2.5-flash', 'gemini-2.5-pro']);
    expect(await withFetch(list, () => listModels(OTHER, 'k'))).toEqual(['models/gemini-2.5-flash', 'models/gemini-2.5-pro']);
  });
});

describe('Workers never log (PRIVACY.md §3)', () => {
  it('has no console calls in Worker or shared code', async () => {
    const { readdirSync, readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const { fileURLToPath } = await import('node:url');
    const root = fileURLToPath(new URL('..', import.meta.url));
    const files = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? files(join(dir, e.name)) : /\.(ts|js|mjs)$/.test(e.name) ? [join(dir, e.name)] : [],
      );
    const offenders = ['workers/proxy/src', 'workers/counters/src', 'shared/src']
      .flatMap((d) => files(join(root, d)))
      .flatMap((f) =>
        readFileSync(f, 'utf8')
          .split('\n')
          .map((line, i) => ({ f, i: i + 1, line }))
          .filter(({ line }) => /\bconsole\s*(\.\s*\w+\s*\(|\[)/.test(line)),
      )
      .map(({ f, i, line }) => `${f.slice(root.length)}:${i}: ${line.trim()}`);
    expect(offenders).toEqual([]);
  });
});

describe('provider stream end', () => {
  const sse = (finish: string) =>
    [
      `data: ${JSON.stringify({ choices: [{ delta: { content: 'Hello' } }] })}`,
      `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: finish }] })}`,
      'data: [DONE]',
      '',
    ].join('\n\n');
  const run = async (finish: string) => {
    const { streamChat } = await import('../workers/proxy/src/provider');
    const real = globalThis.fetch;
    globalThis.fetch = async () => new Response(sse(finish), { status: 200 });
    try {
      const gen = streamChat({ baseUrl: 'https://example.com/v1', apiKey: 'k', model: 'm' }, []);
      let r = await gen.next();
      const text: string[] = [];
      while (!r.done) {
        text.push(r.value);
        r = await gen.next();
      }
      return { text: text.join(''), end: r.value };
    } finally {
      globalThis.fetch = real;
    }
  };
  it('reports a normal end as finished, not truncated', async () => {
    expect(await run('stop')).toEqual({ text: 'Hello', end: { finished: true, truncated: false } });
  });
  it('reports finish_reason "length" as truncated', async () => {
    expect(await run('length')).toEqual({ text: 'Hello', end: { finished: true, truncated: true } });
  });
});
