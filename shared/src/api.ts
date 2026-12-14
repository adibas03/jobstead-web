/**
 * Wire contract between the web app and the Proxy Worker.
 * Kept in one file so both sides change together.
 */
import type { FeedbackChoice, Outcome } from './counters';

/** Bump when the consent copy changes, so browsers ask again. */
export const CONSENT_VERSION = '1';

export const HEADER_CLIENT = 'X-Jobstead-Client'; // per-browser random id (friction signal only)
export const HEADER_SESSION = 'X-Jobstead-Session'; // per-tab random id
export const HEADER_CONSENT = 'X-Jobstead-Consent'; // CONSENT_VERSION once agreed
export const HEADER_BYOK_KEY = 'X-BYOK-Key'; // user's own key; forwarded only, never kept
export const HEADER_BYOK_BASE = 'X-BYOK-Base'; // user's OpenAI-compatible base URL

export type ContentPart = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } };

export interface WireMessage {
  role: 'user' | 'assistant';
  content: string | ContentPart[];
}

/** One "I applied / I skipped" choice, folded into the exported file. */
export interface FeedbackChoiceEntry {
  role: string;
  company?: string;
  title?: string;
  choice: FeedbackChoice;
}

export interface ChatRequest {
  /** Random id per user turn. A Resend reuses it so nothing is counted twice. */
  request_id: string;
  mode: 'chat' | 'export';
  /** Jobstead.md tag (e.g. "v3.7"); omitted = latest. */
  version?: string;
  messages: WireMessage[];
  /** BYOK model name. The key and base URL travel in headers. */
  model?: string;
  /** Export only: "I applied/skipped" choices to fold into the file. */
  choices?: FeedbackChoiceEntry[];
}

export interface Allowance {
  limit: number;
  used: number;
  revisions_limit: number;
  revisions_used: number;
}

export interface Status {
  /** Which path these numbers describe. */
  mode: 'shared' | 'byok';
  /** Whether the operator has configured a shared key at all. */
  shared_available: boolean;
  /** `per_message`: resume/cover allowances refresh with every message.
   *  `per_window`: they are counted across the whole window. */
  allowance_scope: 'per_message' | 'per_window';
  window_hours: number;
  window_ends_at: string;
  /** True once anything has been used in this window. */
  touched: boolean;
  messages: { limit: number; used: number };
  resume: Allowance;
  cover_letter: Allowance;
  post_limit_download_used: boolean;
  /** Global cap reached: shared key unavailable for everyone until `paused_until`. */
  paused: boolean;
  paused_until?: string;
  versions: Array<{ tag: string; latest: boolean }>;
}


/** Event pushed to the browser for every tag the Worker stripped. */
export interface TagEvent {
  event: Outcome;
  role?: string;
  company?: string;
  title?: string;
  url?: string;
  revision?: boolean;
  /** Raw tag text so the browser can replay it in history (see README). */
  raw: string;
  /** Signed, single-use token for the "I applied / I skipped" buttons. */
  feedback_token?: string;
}

export type ErrorCode =
  | 'bad_request'
  | 'origin_not_allowed'
  | 'consent_required'
  | 'rate_limited'
  | 'trial_paused'
  | 'download_used'
  | 'shared_unavailable'
  | 'byok_invalid'
  | 'provider_error'
  | 'file_unavailable'
  | 'internal';

export interface ApiError {
  code: ErrorCode;
  message: string;
  status?: Status;
}

/** Markers the model wraps the exported file in. */
export const EXPORT_BEGIN = '<<<JOBSTEAD_FILE_BEGIN>>>';
export const EXPORT_END = '<<<JOBSTEAD_FILE_END>>>';

/** Pull the file out of an export reply (tolerates missing end marker or a code fence). */
export function extractExport(text: string): string | null {
  const b = text.indexOf(EXPORT_BEGIN);
  if (b < 0) return null;
  let body = text.slice(b + EXPORT_BEGIN.length);
  const e = body.indexOf(EXPORT_END);
  if (e >= 0) body = body.slice(0, e);
  body = body.replace(/^\s*```(?:markdown|md)?\s*\n/, '').replace(/\n```\s*$/, '');
  body = body.trim();
  return body.length > 200 && body.includes('# Jobstead') ? body + '\n' : null;
}

/**
 * Markers the model wraps a complete resume or cover letter in, so the page
 * can show it on its own with download buttons:
 *
 *   <<<DOC_BEGIN:resume>>>
 *   …the document as Markdown…
 *   <<<DOC_END>>>
 */
export const DOC_KINDS = ['resume', 'cover_letter'] as const;
export type DocKind = (typeof DOC_KINDS)[number];
export const docBegin = (kind: DocKind) => `<<<DOC_BEGIN:${kind}>>>`;
export const DOC_END = '<<<DOC_END>>>';

export type ReplyPart = { type: 'text'; text: string } | { type: 'doc'; kind: DocKind; text: string; closed: boolean };

const DOC_BEGIN_RE = /<<<DOC_BEGIN:([a-z_]+)>>>/;

/**
 * Split a reply into prose and documents. Tolerates a missing end marker (a
 * reply cut off mid-document, or still streaming), a code fence around the
 * document, and hides a marker that has only partly arrived.
 */
export function splitDocs(text: string): ReplyPart[] {
  const parts: ReplyPart[] = [];
  const pushText = (t: string) => {
    if (t.trim()) parts.push({ type: 'text', text: t });
  };
  let rest = text;
  for (;;) {
    const m = DOC_BEGIN_RE.exec(rest);
    if (!m) break;
    pushText(rest.slice(0, m.index));
    const kind: DocKind = (DOC_KINDS as readonly string[]).includes(m[1]) ? (m[1] as DocKind) : 'resume';
    let body = rest.slice(m.index + m[0].length);
    const e = body.indexOf(DOC_END);
    const closed = e >= 0;
    rest = closed ? body.slice(e + DOC_END.length) : '';
    if (closed) body = body.slice(0, e);
    else body = body.replace(/<<<[A-Z_]*$/, '');
    body = body.replace(/^\s*```(?:markdown|md)?\s*\n/, '').replace(/\n```\s*$/, '').trim();
    if (body) parts.push({ type: 'doc', kind, text: body, closed });
  }
  pushText(rest.replace(/<<<[A-Z_:a-z]*$/, ''));
  return parts;
}
