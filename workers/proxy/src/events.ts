/**
 * Turning tags from one reply into counter events, defensively.
 *
 * The browser replays earlier tags inside the assistant messages it sends
 * back (they are hidden from display, not from the model), so both the model
 * and this Worker can see what was already tagged in this conversation. We
 * use that to drop double-fires and to only accept a resolution for a
 * dimension that really was `unknown` earlier. History can only REDUCE what
 * gets counted here, never add to it; the counter store's write-time guard
 * and the read-time clamp still apply on top.
 */
import {
  APPLICANT_DIMENSIONS,
  DIMENSION,
  DIMENSIONS,
  bucketFor,
  extractTags,
  UNKNOWN,
  type CounterEvent,
  type Dimension,
  type EventTag,
  type WireMessage,
} from '@jobstead/shared';

const key = (t: { event: string; role?: string }) => `${t.event}|${t.role ?? '-'}`;

interface Seen {
  /** event|role already counted. */
  counted: Set<string>;
  /** event|role -> dimensions still unknown. */
  unknownDims: Map<string, Set<Dimension>>;
}

export function scanHistory(messages: WireMessage[]): Seen {
  const seen: Seen = { counted: new Set(), unknownDims: new Map() };
  for (const m of messages) {
    if (m.role !== 'assistant' || typeof m.content !== 'string') continue;
    for (const t of extractTags(m.content).tags) note(seen, t);
  }
  return seen;
}

function note(seen: Seen, t: EventTag) {
  const k = key(t);
  if (t.resolves) {
    const dims = seen.unknownDims.get(k);
    if (dims) for (const d of resolvedDims(t)) if (bucketFor(d, t.values[d]) !== UNKNOWN) dims.delete(d);
    return;
  }
  if (t.revision) return;
  seen.counted.add(k);
  const unknown = new Set(DIMENSIONS.filter((d) => bucketFor(d, t.values[d]) === UNKNOWN));
  seen.unknownDims.set(k, unknown);
}

const resolvedDims = (t: EventTag): Dimension[] =>
  t.resolves === true ? DIMENSIONS.filter((d) => t.values[d]) : (t.resolves ?? []);

/**
 * Filter this reply's tags into counter events.
 * - revisions never count (they are the same document)
 * - an (event, role) already counted in history or earlier in this reply is dropped
 * - a resolution keeps only the dimensions that were unknown and are now known
 */
export function toCounterEvents(tags: EventTag[], seen: Seen): CounterEvent[] {
  const out: CounterEvent[] = [];
  for (const t of tags) {
    const k = key(t);
    if (t.resolves) {
      const open = seen.unknownDims.get(k);
      if (!open) continue; // nothing earlier to resolve
      const dims = resolvedDims(t).filter((d) => open.has(d) && bucketFor(d, t.values[d]) !== UNKNOWN);
      if (!dims.length) continue;
      out.push({ outcome: t.event, values: t.values, resolves: dims });
      for (const d of dims) open.delete(d);
      continue;
    }
    if (t.revision) continue;
    if (seen.counted.has(k)) continue;
    note(seen, t);
    out.push({ outcome: t.event, values: t.values });
  }
  return out;
}

/**
 * Best-known dimension values for one role, from history plus this reply's
 * tags so far. Used for the values inside a feedback token.
 */
export function roleValues(
  messages: WireMessage[],
  current: EventTag[],
  role: string | undefined,
): Partial<Record<Dimension, string>> {
  const v: Partial<Record<Dimension, string>> = {};
  const all: EventTag[] = [];
  for (const m of messages) {
    if (m.role === 'assistant' && typeof m.content === 'string') all.push(...extractTags(m.content).tags);
  }
  all.push(...current);
  for (const t of all) {
    for (const d of DIMENSIONS) {
      if (bucketFor(d, t.values[d]) === UNKNOWN) continue;
      // Applicant facts are conversation-wide; the job country is per role.
      if (d === DIMENSION.job_country && t.role !== role) continue;
      v[d] = t.values[d];
    }
  }
  return v;
}

/** Most recent applicant values seen in history (for the file_downloaded event). */
export function latestApplicant(messages: WireMessage[]): Partial<Record<Dimension, string>> {
  const v: Partial<Record<Dimension, string>> = {};
  for (const m of messages) {
    if (m.role !== 'assistant' || typeof m.content !== 'string') continue;
    for (const t of extractTags(m.content).tags) {
      for (const d of APPLICANT_DIMENSIONS) {
        if (bucketFor(d, t.values[d]) !== UNKNOWN) v[d] = t.values[d];
      }
    }
  }
  return v;
}
