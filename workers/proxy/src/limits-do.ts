/**
 * Rate limits, global cap and feedback-token nonces (brief §5).
 *
 * One Durable Object class, used under three kinds of name:
 *
 *   net:<hmac>    per-network, per-window allowance holder. The name is
 *                 HMAC(secret, ip | country | window index). Inside it, each
 *                 browser has a record keyed by HMAC(secret, browser id | window).
 *   global:<day>  shared-key calls for one UTC day (the global cap).
 *   fb:<xx>       used feedback-token nonces (single-use buttons).
 *
 * PRIVACY: no raw IP, country, browser id or session id is ever written here.
 * Only one-way HMACs are written. The window index is part of the HMAC input,
 * so the same browser gets an unrelated key in every window. An alarm deletes
 * each instance's storage when its window ends. These are friction signals,
 * not identity: clearing storage, switching network or using a VPN gets a
 * fresh allowance. That is accepted; the global cap is the hard backstop.
 *
 * Durable Objects run one request at a time per instance, so the
 * read-modify-write below cannot interleave within an instance.
 */
import { DurableObject } from 'cloudflare:workers';

export interface BrowserUse {
  messages: number;
  resume: number;
  resume_rev: number;
  cover: number;
  cover_rev: number;
  post_limit_download_used: boolean;
}

interface Reservation {
  b: string;
  kind: 'chat' | 'export_post_limit' | 'free';
  exp: number;
}

interface NetState {
  window: number;
  net_messages: number;
  browsers: Record<string, BrowserUse>;
  reservations: Record<string, Reservation>;
  /** request_ids already completed in this window (Resend dedupe). */
  committed: Record<string, 1>;
}

export interface LimitSpec {
  messages: number;
  resumes: number;
  resumeRevisions: number;
  covers: number;
  coverRevisions: number;
  networkMultiplier: number;
  scope: 'per_message' | 'per_window';
}

export type BeginResult =
  | { ok: true; duplicate: boolean; use: BrowserUse }
  | { ok: false; reason: 'rate_limited' | 'download_used'; use: BrowserUse };

export interface Usage {
  resume: number;
  resume_rev: number;
  cover: number;
  cover_rev: number;
}

const RESERVATION_MS = 5 * 60 * 1000;

const empty = (): BrowserUse => ({
  messages: 0,
  resume: 0,
  resume_rev: 0,
  cover: 0,
  cover_rev: 0,
  post_limit_download_used: false,
});

export class LimitsDO extends DurableObject {
  // ---------- per-network allowance ----------

  private async load(window: number, windowEndsAt: number): Promise<NetState> {
    let s = await this.ctx.storage.get<NetState>('s');
    if (!s || s.window !== window) {
      s = { window, net_messages: 0, browsers: {}, reservations: {}, committed: {} };
      // Delete everything shortly after the window ends.
      await this.ctx.storage.setAlarm(windowEndsAt + 60_000);
    }
    const now = Date.now();
    for (const [id, r] of Object.entries(s.reservations)) if (r.exp < now) delete s.reservations[id];
    return s;
  }

  private pending(s: NetState, b?: string, kind?: Reservation['kind']) {
    return Object.values(s.reservations).filter((r) => (!b || r.b === b) && (!kind || r.kind === kind)).length;
  }

  async status(b: string, window: number, windowEndsAt: number): Promise<BrowserUse> {
    const s = await this.load(window, windowEndsAt);
    return s.browsers[b] ?? empty();
  }

  /**
   * Reserve before calling the AI. Nothing is charged here: a message is
   * charged only by commit() after a completed reply. The reservation stops
   * parallel requests from overshooting the limit while replies are in flight.
   */
  async begin(a: {
    b: string;
    window: number;
    windowEndsAt: number;
    requestId: string;
    mode: 'chat' | 'export';
    byok: boolean;
    spec: LimitSpec;
  }): Promise<BeginResult> {
    const s = await this.load(a.window, a.windowEndsAt);
    const use = s.browsers[a.b] ?? empty();
    if (s.committed[a.requestId]) return { ok: true, duplicate: true, use };

    const exp = Date.now() + RESERVATION_MS;
    if (a.byok) {
      // BYOK bypasses limits; the reservation exists only for Resend dedupe.
      s.reservations[a.requestId] = { b: a.b, kind: 'free', exp };
    } else if (a.mode === 'chat') {
      const mine = use.messages + this.pending(s, a.b, 'chat');
      const net = s.net_messages + this.pending(s, undefined, 'chat');
      if (mine >= a.spec.messages || net >= a.spec.messages * a.spec.networkMultiplier) {
        return { ok: false, reason: 'rate_limited', use };
      }
      s.reservations[a.requestId] = { b: a.b, kind: 'chat', exp };
    } else {
      // Export: free until the user is rate-limited; then exactly one.
      const limited = use.messages >= a.spec.messages;
      if (limited) {
        if (use.post_limit_download_used || this.pending(s, a.b, 'export_post_limit')) {
          return { ok: false, reason: 'download_used', use };
        }
        s.reservations[a.requestId] = { b: a.b, kind: 'export_post_limit', exp };
      } else {
        s.reservations[a.requestId] = { b: a.b, kind: 'free', exp };
      }
    }
    await this.ctx.storage.put('s', s);
    return { ok: true, duplicate: false, use };
  }

  /** Charge a completed request. Idempotent per request id. */
  async commit(a: { requestId: string; window: number; windowEndsAt: number; usage?: Usage }): Promise<BrowserUse | null> {
    const s = await this.load(a.window, a.windowEndsAt);
    const r = s.reservations[a.requestId];
    if (!r || s.committed[a.requestId]) return null;
    const use = (s.browsers[r.b] ??= empty());
    if (r.kind === 'chat') {
      use.messages += 1;
      s.net_messages += 1;
      if (a.usage) {
        use.resume += a.usage.resume;
        use.resume_rev += a.usage.resume_rev;
        use.cover += a.usage.cover;
        use.cover_rev += a.usage.cover_rev;
      }
    } else if (r.kind === 'export_post_limit') {
      use.post_limit_download_used = true;
    }
    delete s.reservations[a.requestId];
    s.committed[a.requestId] = 1;
    await this.ctx.storage.put('s', s);
    return use;
  }

  /** A failed request costs nothing. */
  async release(a: { requestId: string; window: number; windowEndsAt: number }): Promise<void> {
    const s = await this.load(a.window, a.windowEndsAt);
    if (s.reservations[a.requestId]) {
      delete s.reservations[a.requestId];
      await this.ctx.storage.put('s', s);
    }
  }

  // ---------- global cap ----------

  /** Count one shared-key AI call for today. Returns false if the cap is reached. */
  async takeGlobal(cap: number, dayEndsAt: number): Promise<boolean> {
    const n = (await this.ctx.storage.get<number>('n')) ?? 0;
    if (n >= cap) return false;
    if (n === 0) await this.ctx.storage.setAlarm(dayEndsAt + 60_000);
    await this.ctx.storage.put('n', n + 1);
    return true;
  }

  async peekGlobal(): Promise<number> {
    return (await this.ctx.storage.get<number>('n')) ?? 0;
  }

  // ---------- feedback nonces ----------

  /** True the first time a nonce is seen, false after. */
  async useNonce(nonce: string, exp: number): Promise<boolean> {
    const key = `n:${nonce}`;
    if (await this.ctx.storage.get(key)) return false;
    await this.ctx.storage.put(key, exp);
    const alarm = await this.ctx.storage.getAlarm();
    if (!alarm || alarm > exp) await this.ctx.storage.setAlarm(exp + 60_000);
    return true;
  }

  async alarm(): Promise<void> {
    // Expired window / day / nonces: wipe. Nonce buckets keep unexpired entries.
    const now = Date.now();
    const all = await this.ctx.storage.list<number>({ prefix: 'n:' });
    if (all.size) {
      let next = Infinity;
      for (const [k, exp] of all) {
        if (exp < now) await this.ctx.storage.delete(k);
        else next = Math.min(next, exp);
      }
      if (next !== Infinity) await this.ctx.storage.setAlarm(next + 60_000);
      return;
    }
    await this.ctx.storage.deleteAll();
  }
}
