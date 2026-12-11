/**
 * Anonymous aggregate counters (brief §6), in one Durable Object instance.
 *
 * Storage is a single SQLite table: (dim, bucket, outcome) -> n.
 *   - dim is one of the three dimension maps (never crossed: §6.3 / §9.4)
 *   - the ONLY write is `n = n + 1` (increment-only, §9.11)
 *   - no identifier of any kind is ever written here (§9.3). The method
 *     signatures below accept only outcome + coarse dimension values.
 *
 * Why a Durable Object rather than KV (agreed with the project owner): KV's
 * free tier allows 1,000 writes/day and has no atomic increment, so concurrent
 * read-modify-write would lose counts. A DO is strongly consistent, which
 * makes the write-time guard exact. The read-time clamp (shared/counters.ts)
 * is still applied on every display as the authoritative safety net.
 */
import { DurableObject } from 'cloudflare:workers';
import {
  DIMENSIONS,
  dimKey,
  expandNewEvent,
  expandResolution,
  UNKNOWN,
  UNKNOWN_RESOLVED,
  type CounterEvent,
  type IncrementOp,
  type RawSnapshot,
  type RawCounts,
  type Outcome,
} from '@jobstead/shared';

export class CountersDO extends DurableObject {
  private ready = false;

  private init() {
    if (this.ready) return;
    this.ctx.storage.sql.exec(
      `CREATE TABLE IF NOT EXISTS counts (
         dim TEXT NOT NULL, bucket TEXT NOT NULL, outcome TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0,
         PRIMARY KEY (dim, bucket, outcome))`,
    );
    this.ready = true;
  }

  private inc(op: IncrementOp) {
    // The one and only write: +1.
    this.ctx.storage.sql.exec(
      `INSERT INTO counts (dim, bucket, outcome, n) VALUES (?, ?, ?, 1)
       ON CONFLICT (dim, bucket, outcome) DO UPDATE SET n = n + 1`,
      dimKey(op.dim),
      op.bucket,
      op.outcome,
    );
  }

  private get(dim: string, bucket: string, outcome: Outcome): number {
    const row = this.ctx.storage.sql
      .exec<{ n: number }>(`SELECT n FROM counts WHERE dim = ? AND bucket = ? AND outcome = ?`, dim, bucket, outcome)
      .toArray()[0];
    return row?.n ?? 0;
  }

  /** Apply a batch of events from one completed reply / button press. */
  async apply(events: CounterEvent[]): Promise<void> {
    this.init();
    this.ctx.storage.transactionSync(() => {
      for (const ev of events) {
        if (ev.resolves?.length) {
          for (const pair of expandResolution(ev)) {
            // ---- Write-time guard (brief §6.4 guard #1) ----
            // Only resolve if there is an outstanding unknown to resolve.
            // If unknown_resolved >= unknown already, this is almost certainly
            // a double-fire from the model: apply NEITHER half of the pair.
            // (In a DO this read is exact; the read-time clamp still exists
            // because the snapshot path and any future store may not be.)
            const d = dimKey(pair.real.dim);
            const unknown = this.get(d, UNKNOWN, pair.real.outcome);
            const resolved = this.get(d, UNKNOWN_RESOLVED, pair.real.outcome);
            if (resolved >= unknown) continue;
            this.inc(pair.real);
            this.inc(pair.resolved);
          }
        } else {
          for (const op of expandNewEvent(ev)) this.inc(op);
        }
      }
    });
  }

  /** Raw counts for the Counters-read Worker. Derived values are never stored. */
  async snapshot(): Promise<RawSnapshot> {
    this.init();
    const counts: RawCounts = {};
    for (const d of DIMENSIONS) counts[dimKey(d)] = {};
    for (const row of this.ctx.storage.sql
      .exec<{ dim: string; bucket: string; outcome: string; n: number }>(`SELECT dim, bucket, outcome, n FROM counts`)
      .toArray()) {
      ((counts[row.dim] ??= {})[row.bucket] ??= {})[row.outcome as Outcome] = row.n;
    }
    return { schema: 1, generated_at: new Date().toISOString(), counts };
  }
}
