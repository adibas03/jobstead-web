/**
 * App state. One module instance is shared by every island on the page, so
 * Home and Chat see the same conversation (frontend memory only: brief §7).
 *
 * Nothing here is sent anywhere except in the request to the Proxy Worker the
 * user triggers. The conversation is never written to storage.
 */
import { createMemo, createRoot, createSignal } from 'solid-js';
import { createStore, produce } from 'solid-js/store';
import { CONSENT_VERSION, extractExport, OUTCOME, type FeedbackChoice, type FeedbackChoiceEntry, type Outcome, type Status, type TagEvent, type WireMessage } from '@jobstead/shared';
import { fetchStatus, sendFeedback, streamChat, type Byok } from './api';
import type { Attachment } from './files';
import { ls, uid } from './storage';
import { putRow } from './tracker-db';

export type FailKind = 'offline' | 'dropped' | 'provider' | 'limit' | 'key';
export type TrackerStatus = 'Reviewed' | 'Apply rec.' | 'Skip rec.' | 'Applied' | 'Skipped';

export interface Msg {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  attachments?: Attachment[];
  /** Assistant: hidden event tags, replayed to the AI in history (never displayed). */
  tags: string[];
  state: 'pending' | 'streaming' | 'done' | 'failed' | 'not_sent';
  /** Assistant: the reply stopped at the length limit. */
  truncated?: boolean;
  requestId?: string;
  fail?: FailKind;
}

export interface RoleInfo {
  role: string;
  company?: string;
  title?: string;
  url?: string;
  status: TrackerStatus;
  token?: string;
  /** The reply that shows the buttons for this role. */
  msgId?: string;
  choice?: FeedbackChoice;
  choosing?: boolean;
  choiceError?: boolean;
}

export type Dialog = null | 'consent' | 'data' | 'byok' | 'blocked';

const CONV_ID = uid();
const CONSENT_KEY = 'jobstead.consent';
const TRACKER_KEY = 'jobstead.tracker';

const [s, set] = createStore({
  messages: [] as Msg[],
  roles: {} as Record<string, RoleInfo>,
  busy: false,
  status: null as Status | null,
  statusLoaded: false,
  mode: 'shared' as 'shared' | 'byok',
  version: '' as string, // '' = latest
  file: null as null | { text: string; at: number },
  download: 'idle' as 'idle' | 'working' | 'error',
  panel: null as null | 'preview' | 'tracker',
  dialog: null as Dialog,
  blocked: null as null | 'used' | 'paused',
  trackerOn: false,
  consent: false,
  draft: '',
  attachments: [] as Attachment[],
  announce: '',
  view: 'home' as 'home' | 'chat',
});
export const state = s;

/** BYOK: key held in this tab's memory only. Never written to storage. */
const [byok, setByok] = createSignal<Byok | null>(null);
export { byok };

const [now, setNow] = createSignal(Date.now());
export { now };

/** Bumped after each tracker write, so the panel re-reads IndexedDB. */
const [trackerTick, setTrackerTick] = createSignal(0);
export { trackerTick };

let pendingAfterConsent: (() => void) | null = null;
let initialised = false;
let pushedChat = false;

export function init() {
  if (initialised || typeof window === 'undefined') return;
  initialised = true;
  set({ consent: ls.get(CONSENT_KEY) === CONSENT_VERSION, trackerOn: ls.get(TRACKER_KEY) === '1' });
  refreshStatus();
  setInterval(() => {
    setNow(Date.now());
    const end = s.status ? Date.parse(s.status.window_ends_at) : 0;
    if (end && Date.now() > end + 2000) refreshStatus();
  }, 30_000);
  // Leave-page warning while there is work not covered by a download.
  window.addEventListener('beforeunload', (e) => {
    if (hasUnsavedWork()) {
      e.preventDefault();
      // e.returnValue = '';
    }
  });
  // View follows the URL hash so Back returns to Home.
  const syncView = () => setView(location.hash === '#chat' ? 'chat' : 'home', false);
  window.addEventListener('hashchange', syncView);
  syncView();
}

export async function refreshStatus() {
  const st = await fetchStatus();
  set({ status: st ?? s.status, statusLoaded: true });
}

export function setView(view: 'home' | 'chat', push = true) {
  set('view', view);
  document.documentElement.dataset.view = view;
  if (push) {
    if (view === 'chat' && location.hash !== '#chat') {
      location.hash = 'chat';
      pushedChat = true;
    }
    if (view === 'home' && location.hash === '#chat') {
      // Only step back if we added the entry; a visitor who landed on #chat stays on the site.
      if (pushedChat) history.back();
      else history.replaceState(null, '', location.pathname + location.search);
      pushedChat = false;
    }
  }
  if (view === 'chat') queueMicrotask(() => document.getElementById('composer-input')?.focus());
}

export const say = (text: string) => {
  set('announce', '');
  queueMicrotask(() => set('announce', text));
};

// ------------------------------------------------------------ derived ----
const derived = createRoot(() => {
  const started = createMemo(() => s.messages.some((m) => m.role === 'user' && m.state === 'done'));
  const doneCount = createMemo(() => s.messages.filter((m) => m.state === 'done').length);
  const fileStale = createMemo(() => !!s.file && doneCount() > s.file.at);
  const shared = createMemo(() => s.mode === 'shared');
  const limitReached = createMemo(() => shared() && !!s.status && s.status.messages.used >= s.status.messages.limit);
  const paused = createMemo(() => shared() && !!s.status?.paused);
  const sharedOff = createMemo(() => shared() && !!s.status && !s.status.shared_available);
  const locked = createMemo(() => limitReached() || paused() || sharedOff());
  return { started, doneCount, fileStale, limitReached, paused, sharedOff, locked };
});
export const { started, fileStale, limitReached, paused, sharedOff, locked } = derived;

export function hasUnsavedWork() {
  return s.messages.length > 0 && (!s.file || fileStale());
}

// -------------------------------------------------------------- consent ----
export function needConsent(then: () => void): boolean {
  if (s.consent) return false;
  pendingAfterConsent = then;
  set('dialog', 'consent');
  return true;
}
export function agreeConsent() {
  ls.set(CONSENT_KEY, CONSENT_VERSION);
  set({ consent: true, dialog: null });
  const next = pendingAfterConsent;
  pendingAfterConsent = null;
  next?.();
}
export function cancelConsent() {
  pendingAfterConsent = null; // nothing is sent; the draft stays in the composer
  set('dialog', null);
}

export const openDialog = (d: Dialog) => set('dialog', d);
export const closeDialog = () => set('dialog', null);
export const setPanel = (p: null | 'preview' | 'tracker') => set('panel', p);
export const setDraft = (t: string) => set('draft', t);
export const addAttachment = (a: Attachment) => set('attachments', (l) => [...l, a]);
export const removeAttachment = (i: number) => set('attachments', (l) => l.filter((_, j) => j !== i));
export const setVersion = (v: string) => set('version', v);

// ------------------------------------------------------------ messages ----
function wire(): WireMessage[] {
  const out: WireMessage[] = [];
  for (const m of s.messages) {
    if (m.role === 'user' && (m.state === 'done' || m.state === 'pending')) {
      out.push({
        role: 'user',
        content: m.attachments?.length
          ? [...(m.text ? [{ type: 'text' as const, text: m.text }] : []), ...m.attachments.flatMap((a) => a.parts)]
          : m.text,
      });
    } else if (m.role === 'assistant' && m.state === 'done') {
      // Incomplete replies are never sent back (spec: Network errors and resend).
      out.push({ role: 'assistant', content: m.tags.length ? `${m.text}\n\n${m.tags.join('\n')}` : m.text });
    }
  }
  return out;
}

const idx = (id: string) => s.messages.findIndex((m) => m.id === id);
const patch = (id: string, p: Partial<Msg>) => {
  const i = idx(id);
  if (i >= 0) set('messages', i, p);
};

export function send() {
  const text = s.draft.trim();
  const attachments = s.attachments.length ? [...s.attachments] : undefined;
  if ((!text && !attachments) || s.busy || locked()) return;
  if (needConsent(send)) return;

  // An earlier unsent message stays in the thread, marked "Not sent", and is
  // left out of what goes to the AI. Its partial reply (if any) is dropped.
  set(
    'messages',
    produce((ms) => {
      for (let i = ms.length - 1; i >= 0; i--) {
        const m = ms[i];
        if (m.role === 'assistant' && m.state === 'failed') ms.splice(i, 1);
        else if (m.role === 'user' && m.state === 'failed') m.state = 'not_sent';
      }
    }),
  );
  const user: Msg = { id: uid(), role: 'user', text, attachments, tags: [], state: 'pending', requestId: uid() };
  set('messages', (ms) => [...ms, user]);
  set({ draft: '', attachments: [] });
  void run(user.id);
}

export function resend(userId: string) {
  if (s.busy) return; // one at a time; repeat presses ignored
  const i = idx(userId);
  if (i < 0) return;
  set(
    'messages',
    produce((ms) => {
      // Resend replaces the incomplete reply: no duplicate bubble, same request id.
      if (ms[i + 1]?.role === 'assistant' && ms[i + 1].state !== 'done') ms.splice(i + 1, 1);
      ms[i].state = 'pending';
      ms[i].fail = undefined;
    }),
  );
  void run(userId);
}

async function run(userId: string) {
  const user = s.messages[idx(userId)];
  if (!user) return;
  set('busy', true);
  const asst: Msg = { id: uid(), role: 'assistant', text: '', tags: [], state: 'streaming' };
  set('messages', produce((ms) => ms.splice(idx(userId) + 1, 0, asst)));

  // Buffer tokens to one store update per frame (smooth, cheap re-render).
  let pending = '';
  let frame = 0;
  const flush = () => {
    frame = 0;
    if (!pending) return;
    const add = pending;
    pending = '';
    const i = idx(asst.id);
    if (i >= 0) set('messages', i, 'text', (t) => t + add);
  };

  /** Roles this reply tagged: their decision buttons move here once it completes. */
  const tagged = new Set<string>();
  const outcome = await streamChat(
    { request_id: user.requestId!, mode: 'chat', version: s.version || undefined, messages: wire() },
    s.mode === 'byok' ? byok() : null,
    {
      onText: (t) => {
        pending += t;
        if (!frame) frame = requestAnimationFrame(flush);
      },
      onTag: (ev) => {
        const i = idx(asst.id);
        if (i >= 0) set('messages', i, 'tags', (t) => [...t, ev.raw]);
        handleTag(ev);
        tagged.add(ev.role || '-');
      },
      onStatus: (st) => set('status', st),
    },
  );
  if (frame) cancelAnimationFrame(frame);
  flush();

  if (outcome.ok) {
    followRoles(tagged, asst.id);
    patch(asst.id, { state: 'done', truncated: outcome.truncated });
    patch(userId, { state: 'done' });
    say(outcome.truncated ? 'Jobstead replied, but the reply was cut off at the length limit.' : 'Jobstead replied.');
  } else if (outcome.kind === 'dropped') {
    patch(asst.id, { state: 'failed' });
    patch(userId, { state: 'failed', fail: 'dropped' });
  } else {
    set('messages', produce((ms) => ms.splice(idx(asst.id), 1)));
    let fail: FailKind = 'provider';
    if (outcome.kind === 'offline') fail = 'offline';
    else {
      const { error } = outcome;
      if (error.status) set('status', error.status);
      if (error.code === 'rate_limited' || error.code === 'trial_paused' || error.code === 'shared_unavailable') fail = 'limit';
      else if (error.code === 'byok_invalid') fail = 'key';
      else if (error.code === 'consent_required') {
        ls.set(CONSENT_KEY, '');
        set('consent', false);
      }
    }
    patch(userId, { state: 'failed', fail });
  }
  set('busy', false);
}

// --------------------------------------------------------- roles / tags ----
const STATUS_FOR: Partial<Record<Outcome, TrackerStatus>> = {
  reviewed: 'Reviewed',
  apply_recommended: 'Apply rec.',
  skip_recommended: 'Skip rec.',
};

/**
 * The "I applied / I skipped" buttons follow their role: they sit under the
 * latest completed reply about it (a revision, the cover letter), not the
 * first one, which scrolls away. Once a choice is made, the "Recorded" note
 * stays where it was made.
 */
function followRoles(roles: Set<string>, msgId: string) {
  set(
    'roles',
    produce((all) => {
      for (const role of roles) {
        const r = all[role];
        if (r?.token && !r.choice) r.msgId = msgId;
      }
    }),
  );
}

function handleTag(ev: TagEvent) {
  const role = ev.role || '-';
  set(
    'roles',
    produce((roles) => {
      const r = (roles[role] ??= { role, status: 'Reviewed' });
      if (ev.company) r.company = ev.company;
      if (ev.title) r.title = ev.title;
      if (ev.url) r.url = ev.url;
      const st = STATUS_FOR[ev.event];
      if (st && !r.choice) r.status = st;
      if (ev.feedback_token) r.token = ev.feedback_token; // a later (resolved) token replaces the earlier one
    }),
  );
  saveRole(role);
}

function saveRole(role: string) {
  if (!s.trackerOn) return;
  const r = s.roles[role];
  if (!r) return;
  void putRow({
    key: `${CONV_ID}:${role}`,
    company: r.company ?? '',
    title: r.title ?? '',
    url: r.url ?? '',
    status: r.status,
    updated: Date.now(),
  }).then(() => setTrackerTick((n) => n + 1));
}

export async function choose(role: string, choice: FeedbackChoice) {
  const r = s.roles[role];
  if (!r?.token || r.choice || r.choosing) return;
  set('roles', role, { choosing: true, choiceError: false });
  // No AI call and no message used: just an anonymous +1.
  const ok = await sendFeedback(r.token, choice);
  if (ok) {
    set('roles', role, { choice, choosing: false, status: choice === OUTCOME.applied ? 'Applied' : 'Skipped' });
    saveRole(role);
    say(`Recorded: you ${choice}.`);
  } else {
    set('roles', role, { choosing: false, choiceError: true });
    say("Couldn't record your choice. Try again.");
  }
}

export function setTracker(on: boolean) {
  ls.set(TRACKER_KEY, on ? '1' : '0');
  set('trackerOn', on);
  if (on) for (const role of Object.keys(s.roles)) saveRole(role);
}

// -------------------------------------------------------------- own key ----
export function useOwnKey(k: Byok) {
  setByok({ ...k });
  set({ mode: 'byok', dialog: null });
  say(`Using your key with ${k.model}.`);
}
export function removeKey() {
  setByok(null);
  set({ mode: 'shared', dialog: null });
  say('Key removed. Back on the free trial.');
}
export function switchMode(mode: 'shared' | 'byok') {
  if (mode === 'byok' && !byok()) return set('dialog', 'byok');
  set('mode', mode);
}

// ------------------------------------------------------------- download ----
function saveToDisk(text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = 'Jobstead.md';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Re-save the file already in memory. No AI call, no allowance used. */
export const saveCopy = () => s.file && saveToDisk(s.file.text);

export async function download() {
  if (!started() || s.download === 'working' || s.busy) return;
  if (needConsent(download)) return;
  if (s.mode === 'shared') {
    if (paused() || sharedOff()) return set({ blocked: 'paused', dialog: 'blocked' });
    if (limitReached() && s.status?.post_limit_download_used) return set({ blocked: 'used', dialog: 'blocked' });
  }
  set('download', 'working');
  say('Preparing your file…');
  const choices: FeedbackChoiceEntry[] = Object.values(s.roles)
    .filter((r) => r.choice)
    .map((r) => ({ role: r.role, company: r.company, title: r.title, choice: r.choice! }));
  let text = '';
  const at = derived.doneCount();
  const outcome = await streamChat(
    { request_id: uid(), mode: 'export', version: s.version || undefined, messages: wire(), choices },
    s.mode === 'byok' ? byok() : null,
    { onText: (t) => (text += t), onStatus: (st) => set('status', st) },
  );
  const file = outcome.ok ? extractExport(text) : null;
  if (file) {
    saveToDisk(file);
    set({ file: { text: file, at }, download: 'idle', panel: 'preview' });
    say('Jobstead.md downloaded.');
    return;
  }
  if (!outcome.ok && outcome.kind === 'http') {
    if (outcome.error.status) set('status', outcome.error.status);
    if (outcome.error.code === 'download_used') return set({ download: 'idle', blocked: 'used', dialog: 'blocked' });
    if (outcome.error.code === 'trial_paused') return set({ download: 'idle', blocked: 'paused', dialog: 'blocked' });
  }
  set('download', 'error');
  say("The download didn't finish. Your chat is still here.");
}
export const dismissDownloadError = () => set('download', 'idle');
