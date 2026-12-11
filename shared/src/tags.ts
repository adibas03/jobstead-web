/**
 * Event-tag grammar (brief §6.1).
 *
 *   <!--event:NAME;key:value;key:value-->
 *
 * - NAME is one of MODEL_OUTCOMES.
 * - Pairs are separated by `;`, keys from values by the FIRST `:` (so URLs
 *   with `:` in them survive).
 * - Known keys:
 *     applicant_country  ISO alpha-3 or `unknown`
 *     applicant_level    intern|entry|mid|senior|lead|manager|executive|unknown
 *     job_country        ISO alpha-3 or `unknown`
 *     role               short per-conversation role id the model assigns (r1, r2, …)
 *     company, title, url  tracker fields: forwarded to the browser only,
 *                        never counted, never stored server-side
 *     revision           `true` for a resume / cover-letter revision
 *     resolved_from_unknown  `true`, or a comma list of dimension names. Marks
 *                        the tag as a RESOLUTION of an earlier `unknown`, not a
 *                        new event (brief §6.4).
 * - Any other HTML comment in model output is also removed from display.
 *
 * The parser is deliberately forgiving: unknown keys are ignored, bad values
 * become `unknown`, and a tag that never closes is flushed as plain text.
 */

import { DIMENSIONS, MODEL_OUTCOMES, type Dimension, type Outcome } from './counters';

export interface EventTag {
  event: Outcome;
  role?: string;
  values: Partial<Record<Dimension, string>>;
  company?: string;
  title?: string;
  url?: string;
  revision?: boolean;
  /** Set when the tag is a resolution. `true` = every dimension given in the tag. */
  resolves?: Dimension[] | true;
}

const MAX_TAG = 1200;
const MAX_VALUE = 300;

const clean = (v: string) =>
  v
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .trim()
    .slice(0, MAX_VALUE);

/** Parse the inside of `<!-- ... -->`. Returns null if it is not an event tag. */
export function parseTagBody(body: string): EventTag | null {
  const parts = body.trim().split(';');
  const head = parts.shift() ?? '';
  const m = /^event\s*:\s*([a-z_]+)$/i.exec(head.trim());
  if (!m) return null;
  const event = m[1].toLowerCase() as Outcome;
  if (!(MODEL_OUTCOMES as readonly string[]).includes(event)) return null;

  const tag: EventTag = { event, values: {} };
  for (const p of parts) {
    const i = p.indexOf(':');
    if (i < 0) continue;
    const key = p.slice(0, i).trim().toLowerCase();
    const val = clean(p.slice(i + 1));
    if (!val) continue;
    if ((DIMENSIONS as readonly string[]).includes(key)) tag.values[key as Dimension] = val;
    else if (key === 'role') tag.role = val.slice(0, 32);
    else if (key === 'company') tag.company = val;
    else if (key === 'title') tag.title = val;
    else if (key === 'url') tag.url = /^https?:\/\//i.test(val) ? val : undefined;
    else if (key === 'revision') tag.revision = /^(true|yes|1)$/i.test(val);
    else if (key === 'resolved_from_unknown') {
      if (/^(true|yes|1)$/i.test(val)) tag.resolves = true;
      else {
        const dims = val
          .split(',')
          .map((s) => s.trim().toLowerCase())
          .filter((s): s is Dimension => (DIMENSIONS as readonly string[]).includes(s));
        if (dims.length) tag.resolves = dims;
      }
    }
  }
  return tag;
}

/** Serialise a tag back to the grammar (used to replay tags in history). */
export function formatTag(t: EventTag): string {
  const kv: string[] = [`event:${t.event}`];
  if (t.role) kv.push(`role:${t.role}`);
  for (const d of DIMENSIONS) if (t.values[d]) kv.push(`${d}:${t.values[d]}`);
  if (t.company) kv.push(`company:${t.company.replace(/;/g, ',')}`);
  if (t.title) kv.push(`title:${t.title.replace(/;/g, ',')}`);
  if (t.url) kv.push(`url:${t.url.replace(/;/g, '%3B')}`);
  if (t.revision) kv.push('revision:true');
  if (t.resolves) kv.push(`resolved_from_unknown:${t.resolves === true ? 'true' : t.resolves.join(',')}`);
  return `<!--${kv.join(';')}-->`;
}

/** Find every event tag in a complete string (non-streaming). */
export function extractTags(text: string): { text: string; tags: EventTag[] } {
  const s = new TagStripper();
  const out = s.push(text) + s.flush();
  return { text: out, tags: s.drain() };
}

/**
 * Streaming stripper. Feed it model text in arbitrary chunks; it returns the
 * displayable text (comments removed) and collects parsed event tags. Holds
 * back only the minimum needed to recognise a tag split across chunks.
 */
export class TagStripper {
  private buf = '';
  private tags: EventTag[] = [];

  push(chunk: string): string {
    this.buf += chunk;
    let out = '';
    for (;;) {
      const start = this.buf.indexOf('<!--');
      if (start < 0) {
        // Keep a possible partial opener ("<", "<!", "<!-") at the end.
        const keep = partialOpener(this.buf);
        out += this.buf.slice(0, this.buf.length - keep);
        this.buf = this.buf.slice(this.buf.length - keep);
        return out;
      }
      out += this.buf.slice(0, start);
      const end = this.buf.indexOf('-->', start + 4);
      if (end < 0) {
        if (this.buf.length - start > MAX_TAG) {
          // Not a real tag: give it back as text rather than swallow output.
          out += this.buf.slice(start, start + 4);
          this.buf = this.buf.slice(start + 4);
          continue;
        }
        this.buf = this.buf.slice(start);
        return out;
      }
      const tag = parseTagBody(this.buf.slice(start + 4, end));
      if (tag) this.tags.push(tag);
      this.buf = this.buf.slice(end + 3);
    }
  }

  /** End of stream: whatever is held back is plain text. */
  flush(): string {
    const rest = this.buf;
    this.buf = '';
    return rest;
  }

  /** Take the tags collected so far. */
  drain(): EventTag[] {
    const t = this.tags;
    this.tags = [];
    return t;
  }
}

function partialOpener(s: string): number {
  for (const p of ['<!-', '<!', '<']) if (s.endsWith(p)) return p.length;
  return 0;
}
