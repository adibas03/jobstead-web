import type { CountersDO } from './counters-do';
import type { LimitsDO } from './limits-do';

/** Worker bindings. Secrets are marked; everything else is a plain var in wrangler.toml. */
export interface Env {
  JOBSTEAD_KV: KVNamespace;
  LIMITS: DurableObjectNamespace<LimitsDO>;
  COUNTERS: DurableObjectNamespace<CountersDO>;

  /** Comma-separated exact origins allowed to call this Worker (strict CORS). */
  ALLOWED_ORIGINS: string;

  /** Shared (trial) provider. SHARED_API_KEY is a secret and never leaves this Worker. */
  SHARED_BASE_URL?: string;
  SHARED_MODEL?: string;
  SHARED_API_KEY?: string; // secret
  /** Optional cap on reply length for the shared key (sent as max_tokens). */
  SHARED_MAX_TOKENS?: string;
  /** Reply cap for "Download my file" on the shared key. The export rewrites
   *  the whole Jobstead.md, so it needs far more room than a chat reply. */
  SHARED_EXPORT_MAX_TOKENS?: string;

  /** HMAC secret for rate-limit keys and feedback tokens. */
  RL_SECRET?: string; // secret

  LIMIT_WINDOW_HOURS?: string;
  LIMIT_MESSAGES?: string;
  LIMIT_RESUMES?: string;
  LIMIT_RESUME_REVISIONS?: string;
  LIMIT_COVER_LETTERS?: string;
  LIMIT_COVER_REVISIONS?: string;
  /** `per_message` (default) or `per_window`. See README "Allowances". */
  ALLOWANCE_SCOPE?: string;
  /** Allowance multiplier for the whole network (IP + country) key. */
  NETWORK_LIMIT_MULTIPLIER?: string;
  /** Global cap: shared-key AI calls per UTC day, for everyone together. */
  GLOBAL_DAILY_CAP?: string;

  JOBSTEAD_REPO?: string;
  JOBSTEAD_BRANCH?: string;
  JOBSTEAD_PATH?: string;
  GITHUB_TOKEN?: string; // optional secret, raises GitHub API rate limits
}

const int = (v: string | undefined, d: number, min = 0) => {
  const n = Number.parseInt(v ?? '', 10);
  return Number.isFinite(n) && n >= min ? n : d;
};

export interface Limits {
  windowHours: number;
  messages: number;
  resumes: number;
  resumeRevisions: number;
  covers: number;
  coverRevisions: number;
  scope: 'per_message' | 'per_window';
  networkMultiplier: number;
  globalDailyCap: number;
}

export function limits(env: Env): Limits {
  return {
    windowHours: int(env.LIMIT_WINDOW_HOURS, 3, 1),
    messages: int(env.LIMIT_MESSAGES, 10),
    resumes: int(env.LIMIT_RESUMES, 1),
    resumeRevisions: int(env.LIMIT_RESUME_REVISIONS, 1),
    covers: int(env.LIMIT_COVER_LETTERS, 1),
    coverRevisions: int(env.LIMIT_COVER_REVISIONS, 1),
    scope: env.ALLOWANCE_SCOPE === 'per_window' ? 'per_window' : 'per_message',
    networkMultiplier: int(env.NETWORK_LIMIT_MULTIPLIER, 3, 1),
    globalDailyCap: int(env.GLOBAL_DAILY_CAP, 500),
  };
}

export function repo(env: Env) {
  return {
    repo: env.JOBSTEAD_REPO || 'adibas03/jobstead',
    branch: env.JOBSTEAD_BRANCH || 'master',
    path: env.JOBSTEAD_PATH || 'Jobstead.md',
  };
}

export const allowedOrigins = (env: Env) =>
  (env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim().replace(/\/$/, ''))
    .filter(Boolean);

/** Used when SHARED_EXPORT_MAX_TOKENS is unset: room for the full file plus the user's additions. */
export const DEFAULT_EXPORT_MAX_TOKENS = 20_000;

export const sharedAvailable = (env: Env) => Boolean(env.SHARED_API_KEY && env.SHARED_BASE_URL && env.SHARED_MODEL);
