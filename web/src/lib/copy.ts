import type { Status } from '@jobstead/shared';

/** "2h 14m" until `iso`. */
export function until(iso: string | undefined, now: number): string {
  if (!iso) return '';
  const mins = Math.max(1, Math.ceil((Date.parse(iso) - now) / 60_000));
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return h ? `${h}h ${m}m` : `${m}m`;
}

const rev = (n: number) => `${n} revision${n === 1 ? '' : 's'}`;
const msgs = (n: number) => `${n} ${n === 1 ? 'message' : 'messages'} left`;

/** Limit line (UI-SPEC §4). Values come from the Proxy Worker; the browser only displays them. */
export function limitLine(st: Status | null, mode: 'shared' | 'byok', model: string | undefined, now: number): string {
  if (mode === 'byok') return `your key · ${model || 'your model'} · no limits from us`;
  if (!st) return 'free trial · allowance unavailable right now';
  if (!st.shared_available) return 'free trial not available here · use your own key';
  if (st.paused) return `free trial paused for everyone · try again ${st.paused_until ? `in ${until(st.paused_until, now)}` : 'later'}`;
  const left = Math.max(0, st.messages.limit - st.messages.used);
  const reset = st.touched ? `resets in ${until(st.window_ends_at, now)}` : `resets every ${st.window_hours}h`;
  if (left === 0) return `0 messages left · resets in ${until(st.window_ends_at, now)}`;
  const r = st.resume;
  const c = st.cover_letter;
  if (st.allowance_scope === 'per_message') {
    return `${msgs(left)} · each can include resume ${r.limit} + ${rev(r.revisions_limit)}, cover letter ${c.limit} + ${rev(c.revisions_limit)} · ${reset}`;
  }
  return `${msgs(left)} · resume ${r.limit - r.used} + ${rev(r.revisions_limit - r.revisions_used)} · cover letter ${c.limit - c.used} + ${rev(c.revisions_limit - c.revisions_used)} · ${reset}`;
}
