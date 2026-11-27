/**
 * Counter model (brief §6). Shared by the Proxy Worker (writes), the
 * Counters-read Worker (serves) and the web app (displays).
 *
 * Shape: one map per dimension, each `bucket -> outcome -> count`.
 * Dimensions are NEVER crossed with each other (brief §6.3 / §9.4): every
 * map is exactly (one dimension) x (outcome). There is no
 * country x level x outcome cell anywhere, by construction.
 *
 * Every counted event increments exactly one bucket in EVERY dimension
 * (using `unknown` when it can't be classified), so each dimension sums to
 * the true event total independently.
 *
 * Everything is increment-only. There are no decrements in this codebase.
 */

export const OUTCOMES = [
  'reviewed',
  'skipped',
  'skip_recommended',
  'applied',
  'apply_recommended',
  'resume_generated',
  'cover_letter_generated',
  'file_downloaded',
] as const;
export type Outcome = (typeof OUTCOMES)[number];

/** Outcomes the model may emit as tags. `applied`/`skipped` come only from the
 * feedback buttons; `file_downloaded` only from a completed export. */
export const MODEL_OUTCOMES: readonly Outcome[] = [
  'reviewed',
  'skip_recommended',
  'apply_recommended',
  'resume_generated',
  'cover_letter_generated',
];

export const DIMENSIONS = ['applicant_country', 'applicant_level', 'job_country'] as const;
export type Dimension = (typeof DIMENSIONS)[number];

/** Map key used in storage and snapshots, e.g. `by_applicant_country`. */
export const dimKey = (d: Dimension) => `by_${d}` as const;

/** Closed applicant-level enum (brief §6.3). Never free text. */
export const LEVELS = ['intern', 'entry', 'mid', 'senior', 'lead', 'manager', 'executive'] as const;
export type Level = (typeof LEVELS)[number];

export const UNKNOWN = 'unknown';
export const UNKNOWN_RESOLVED = 'unknown_resolved';

/** Sentinel buckets that are not "real" values. */
const SPECIAL = new Set([UNKNOWN, UNKNOWN_RESOLVED]);

/** ISO 3166-1 alpha-3 shape check. We accept any three upper-case letters
 * rather than shipping a country table; anything else becomes `unknown`. */
export const isAlpha3 = (v: string) => /^[A-Z]{3}$/.test(v);

/** Normalise a raw dimension value from a tag into a bucket name. */
export function bucketFor(dim: Dimension, raw: string | undefined): string {
  if (!raw) return UNKNOWN;
  const v = raw.trim();
  if (dim === 'applicant_level') {
    const l = v.toLowerCase();
    return (LEVELS as readonly string[]).includes(l) ? l : UNKNOWN;
  }
  const c = v.toUpperCase();
  return isAlpha3(c) && c !== 'UNK' ? c : UNKNOWN;
}

/** Raw stored counts: dimension map -> bucket -> outcome -> n. */
export type RawCounts = Record<string, Record<string, Partial<Record<Outcome, number>>>>;

export interface RawSnapshot {
  schema: 1;
  generated_at: string;
  counts: RawCounts;
}

export interface DimensionView {
  /** Real (classified) buckets only, after the optional display threshold. */
  buckets: Record<string, Partial<Record<Outcome, number>>>;
  /** max(0, unknown - unknown_resolved) per outcome. */
  genuine_unknown: Partial<Record<Outcome, number>>;
  /** sum(real buckets) + genuine_unknown, per outcome. */
  total: Partial<Record<Outcome, number>>;
}

export interface DerivedCounters {
  schema: 1;
  generated_at: string;
  /** Headline totals (brief §6.5). */
  totals: Record<Outcome, number>;
  /** Per-dimension breakdowns, ready for the V1.1 dashboard. */
  dimensions: Record<string, DimensionView>;
  threshold: number;
}

const n = (x: number | undefined) => (typeof x === 'number' && Number.isFinite(x) && x > 0 ? x : 0);

/**
 * THE single helper for every displayed total or bucket (brief §6.4, guard #2:
 * read-time clamp). Nothing derived is ever stored; it is all computed here.
 *
 *   genuine_unknown[o] = max(0, unknown[o] - unknown_resolved[o])
 *   total[o]           = sum(real buckets[o]) + genuine_unknown[o]
 *
 * Because of the clamp, a race that slipped past the write-time guard (#1)
 * can never produce a negative or inflated figure on any display.
 *
 * `threshold` (config flag, default 0 = off): real buckets whose count for an
 * outcome is below it are hidden from `buckets`. They still count towards
 * `total`, so totals stay true; only the breakdown is suppressed.
 */
export function deriveCounters(raw: RawSnapshot | null | undefined, threshold = 0): DerivedCounters {
  const counts = raw?.counts ?? {};
  const dimensions: Record<string, DimensionView> = {};

  for (const d of DIMENSIONS) {
    const map = counts[dimKey(d)] ?? {};
    const view: DimensionView = { buckets: {}, genuine_unknown: {}, total: {} };
    for (const o of OUTCOMES) {
      const unknown = n(map[UNKNOWN]?.[o]);
      const resolved = n(map[UNKNOWN_RESOLVED]?.[o]);
      const genuine = Math.max(0, unknown - resolved);
      let real = 0;
      for (const [bucket, outcomes] of Object.entries(map)) {
        if (SPECIAL.has(bucket)) continue;
        const v = n(outcomes?.[o]);
        if (!v) continue;
        real += v;
        if (threshold > 0 && v < threshold) continue;
        (view.buckets[bucket] ??= {})[o] = v;
      }
      if (genuine) view.genuine_unknown[o] = genuine;
      const total = real + genuine;
      if (total) view.total[o] = total;
    }
    dimensions[dimKey(d)] = view;
  }

  // Each dimension independently sums to the true event total. We read the
  // headline from applicant_country; the others are equal by construction
  // (each event touches exactly one bucket per dimension).
  const head = dimensions[dimKey('applicant_country')];
  const totals = Object.fromEntries(OUTCOMES.map((o) => [o, n(head?.total[o])])) as Record<Outcome, number>;

  return {
    schema: 1,
    generated_at: raw?.generated_at ?? new Date(0).toISOString(),
    totals,
    dimensions,
    threshold,
  };
}

/**
 * A single increment against the counter store. The store applies each op
 * as `count += 1` – there is no other operation.
 */
export interface IncrementOp {
  dim: Dimension;
  bucket: string;
  outcome: Outcome;
}

/** An event as the Proxy Worker hands it to the counter store. */
export interface CounterEvent {
  outcome: Outcome;
  values: Partial<Record<Dimension, string>>;
  /**
   * Dimensions this event *resolves* from an earlier `unknown`. When present
   * the event is NOT a new event: it adds `bucket += 1` and
   * `unknown_resolved += 1` for each listed dimension only (subject to the
   * write-time guard), and touches nothing else.
   */
  resolves?: Dimension[];
}

/**
 * Expand a new (non-resolution) event into its increments: one per dimension.
 */
export function expandNewEvent(ev: CounterEvent): IncrementOp[] {
  return DIMENSIONS.map((dim) => ({ dim, bucket: bucketFor(dim, ev.values[dim]), outcome: ev.outcome }));
}

/**
 * Expand a resolution into its paired increments (brief §6.4). The model sends
 * ONE tag; we produce the pair here. Dimensions whose new value is still
 * unclassifiable produce nothing.
 *
 * The caller (the counter store) must apply the write-time guard (#1) per
 * pair before applying it: if unknown_resolved[o] >= unknown[o], skip the
 * pair entirely.
 */
export function expandResolution(ev: CounterEvent): Array<{ real: IncrementOp; resolved: IncrementOp }> {
  const out: Array<{ real: IncrementOp; resolved: IncrementOp }> = [];
  for (const dim of ev.resolves ?? []) {
    const bucket = bucketFor(dim, ev.values[dim]);
    if (bucket === UNKNOWN) continue;
    out.push({
      real: { dim, bucket, outcome: ev.outcome },
      resolved: { dim, bucket: UNKNOWN_RESOLVED, outcome: ev.outcome },
    });
  }
  return out;
}
