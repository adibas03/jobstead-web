import { For, Match, Show, Switch, createResource, createSignal, onCleanup, onMount, type JSX } from 'solid-js';
import { WEB_REPO_URL } from '../lib/config';
import { limitLine, until } from '../lib/copy';
import { renderMarkdown } from '../lib/markdown';
import {
  byok,
  dismissDownloadError,
  download,
  fileStale,
  init,
  limitReached,
  locked,
  now,
  openDialog,
  paused,
  saveCopy,
  setPanel,
  setTracker,
  setVersion,
  setView,
  started,
  state,
  switchMode,
  trackerTick,
} from '../lib/store';
import { allRows } from '../lib/tracker-db';
import Composer from './Composer';
import Dialogs from './Dialogs';
import { IconBack, IconClose, IconMenu } from './Icons';
import { Lockup, Mark } from './Logo';
import StayNote from './StayNote';
import ThemeToggle from './ThemeToggle';
import Thread from './Thread';
import { Tip } from './Tip';

const AVAILABLE_HINT = 'Available once your chat starts';

// Side panel width when it sits beside the chat. Kept in memory for this
// page only; the CSS also caps it at half the window.
const SIDE_DEFAULT = 440;
const SIDE_MIN = 320;
const [sideWidth, setSideWidth] = createSignal(SIDE_DEFAULT);
const sideMax = () => Math.max(SIDE_MIN, Math.floor(window.innerWidth / 2));
const clampSide = (w: number) => Math.round(Math.min(sideMax(), Math.max(SIDE_MIN, w)));

/** Drag handle on the panel's left edge. Arrow keys resize too; double-click resets. */
function SideResizer() {
  const [dragging, setDragging] = createSignal(false);
  const move = (e: PointerEvent) => setSideWidth(clampSide(window.innerWidth - e.clientX));
  const stop = (e: PointerEvent) => {
    (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
    setDragging(false);
    document.body.classList.remove('resizing');
  };
  const key = (e: KeyboardEvent) => {
    const step = e.shiftKey ? 80 : 24;
    const next = { ArrowLeft: sideWidth() + step, ArrowRight: sideWidth() - step, Home: SIDE_MIN, End: sideMax() }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    setSideWidth(clampSide(next));
  };
  return (
    <div
      class={`side-resize${dragging() ? ' active' : ''}`}
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize panel"
      aria-valuemin={SIDE_MIN}
      aria-valuemax={sideMax()}
      aria-valuenow={Math.min(sideWidth(), sideMax())}
      tabindex="0"
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        setDragging(true);
        document.body.classList.add('resizing');
      }}
      onPointerMove={(e) => dragging() && move(e)}
      onPointerUp={stop}
      onPointerCancel={stop}
      onDblClick={() => setSideWidth(SIDE_DEFAULT)}
      onKeyDown={key}
    />
  );
}

/** Shared frame for the preview and tracker panels. */
function Side(props: { label: string; children: JSX.Element }) {
  return (
    <aside class="side" aria-label={props.label} style={{ '--side-w': `${sideWidth()}px` }}>
      <SideResizer />
      {props.children}
    </aside>
  );
}

/** Download button with the "inactive until the chat starts" behaviour (aria-disabled, focusable). */
function DownloadButton(props: { class: string; label?: string; usedLabel?: boolean; tipBelow?: boolean }) {
  const [tapTip, setTapTip] = createSignal(false);
  const working = () => state.download === 'working';
  const inactive = () => !started();
  const used = () => !!props.usedLabel && state.mode === 'shared' && limitReached() && !paused() && !!state.status?.post_limit_download_used;
  const text = () => (working() ? 'Preparing…' : used() ? 'Download used' : props.label);
  const hintId = `dl-hint-${Math.random().toString(36).slice(2, 8)}`;
  return (
    <Tip text={inactive() ? AVAILABLE_HINT : ''} below={props.tipBelow} end open={inactive() && tapTip()}>
      <button
        type="button"
        class={props.class}
        aria-disabled={inactive() || working() || used() ? 'true' : undefined}
        aria-label={text() ?? 'Download my file'}
        aria-describedby={inactive() ? hintId : undefined}
        disabled={working() || used()}
        onClick={() => {
          if (inactive()) {
            setTapTip(true);
            setTimeout(() => setTapTip(false), 2000);
            return;
          }
          void download();
        }}
      >
        <Show when={!props.label} fallback={text()}>
          <span class="wide">{working() ? 'Preparing…' : 'Download my file'}</span>
          <span class="narrow">{working() ? 'Preparing…' : 'Download'}</span>
        </Show>
        <span id={hintId} class="sr-only">
          {AVAILABLE_HINT}
        </span>
      </button>
    </Tip>
  );
}

function Menu(props: { onClose: () => void }) {
  let el!: HTMLDivElement;
  const onDoc = (e: MouseEvent) => !el.parentElement!.contains(e.target as Node) && props.onClose();
  const onKey = (e: KeyboardEvent) => e.key === 'Escape' && props.onClose();
  onMount(() => {
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    (el.querySelector('button') as HTMLElement | null)?.focus();
  });
  onCleanup(() => {
    document.removeEventListener('mousedown', onDoc);
    document.removeEventListener('keydown', onKey);
  });
  const versions = () => state.status?.versions ?? [];
  const act = (f: () => void) => () => {
    props.onClose();
    f();
  };
  return (
    <div class="menu" ref={el} id="chat-menu">
      <div class="seg" role="group" aria-label="Which key">
        <button type="button" aria-pressed={state.mode === 'shared'} onClick={() => switchMode('shared')}>
          Free trial
        </button>
        <button type="button" aria-pressed={state.mode === 'byok'} onClick={act(() => switchMode('byok'))}>
          My own key
        </button>
      </div>
      <Show when={state.mode === 'byok' && byok()}>
        <div class="sub">
          {byok()!.model} ·
          <button type="button" class="link" onClick={act(() => openDialog('byok'))}>
            change
          </button>
        </div>
      </Show>
      <div class="row">
        <label for="version-select">Jobstead.md version</label>
        <select id="version-select" value={state.version} onChange={(e) => setVersion(e.currentTarget.value)} disabled={!versions().length}>
          <Show when={versions().length} fallback={<option value="">latest</option>}>
            <For each={versions()}>{(v) => <option value={v.latest ? '' : v.tag}>{v.latest ? `${v.tag} (latest)` : v.tag}</option>}</For>
          </Show>
        </select>
      </div>
      <div class="row">
        <button type="button" class="item" onClick={act(() => setPanel('tracker'))}>
          Tracker
        </button>
      </div>
      <Show when={state.file}>
        <div class="row">
          <button type="button" class="item" onClick={act(() => setPanel('preview'))}>
            View downloaded file
          </button>
        </div>
      </Show>
      <div class="row">
        <button type="button" class="item" onClick={act(() => openDialog('data'))}>
          What happens to your data
        </button>
      </div>
      <div class="row">
        <a href={WEB_REPO_URL} target="_blank" rel="noopener noreferrer">
          github
        </a>
        <ThemeToggle below={false} />
      </div>
    </div>
  );
}

function Preview() {
  const [saved, setSaved] = createSignal(false);
  return (
    <Side label="Downloaded file">
      <div class="side-head">
        <h2>Jobstead.md</h2>
        <button
          type="button"
          class="btn"
          onClick={() => {
            saveCopy();
            setSaved(true);
          }}
        >
          {saved() ? 'Saved' : 'Save copy'}
        </button>
        <button type="button" class="icon-btn bare" aria-label="Close preview" onClick={() => setPanel(null)}>
          <IconClose />
        </button>
      </div>
      <div class="side-body">
        <div class="paper md" innerHTML={renderMarkdown(state.file?.text ?? '')} />
      </div>
      <div class="side-foot">Paste this file as your first message in any AI chat to carry on.</div>
    </Side>
  );
}

function TrackerPanel() {
  // Re-read IndexedDB after every tracker write.
  const [rows] = createResource(
    () => (state.trackerOn ? trackerTick() + 1 : null),
    () => allRows(),
  );
  return (
    <Side label="Tracker">
      <div class="side-head">
        <h2>Tracker</h2>
        <button type="button" class="icon-btn bare" aria-label="Close tracker" onClick={() => setPanel(null)}>
          <IconClose />
        </button>
      </div>
      <div class="side-body">
        <label class="check">
          <input type="checkbox" checked={state.trackerOn} onChange={(e) => setTracker(e.currentTarget.checked)} />
          Save a tracker in this browser
        </label>
        <Show when={state.trackerOn}>
          <Show when={rows()?.length} fallback={<p class="small">Roles you review will appear here.</p>}>
            <div class="tracker-scroll">
              <table class="tracker-table">
                <thead>
                  <tr>
                    <th scope="col">Company</th>
                    <th scope="col">Title</th>
                    <th scope="col">URL</th>
                    <th scope="col">Status</th>
                  </tr>
                </thead>
                <tbody>
                  <For each={rows()}>
                    {(r) => (
                      <tr>
                        <td>{r.company || '—'}</td>
                        <td>{r.title || '—'}</td>
                        <td>
                          <Show when={r.url} fallback="—">
                            <a href={r.url} target="_blank" rel="noopener noreferrer nofollow">
                              {r.url.replace(/^https?:\/\//, '').slice(0, 40)}
                            </a>
                          </Show>
                        </td>
                        <td>{r.status}</td>
                      </tr>
                    )}
                  </For>
                </tbody>
              </table>
            </div>
          </Show>
        </Show>
      </div>
      <div class="side-foot">Stays in this browser. Never sent to our server.</div>
    </Side>
  );
}

function LockCard() {
  const isPaused = () => paused() || (!!state.status && !state.status.shared_available);
  const left = () => until(state.status?.window_ends_at, now());
  const note = () =>
    !started()
      ? 'There is nothing to download until a chat has started.'
      : isPaused()
        ? 'The download uses the AI, so it is paused too. With your own key you can download now.'
        : state.status?.post_limit_download_used
          ? 'You have used the one download for this window.'
          : 'You can still download your file once before the reset.';
  return (
    <section class="lock" aria-labelledby="lock-title">
      <h2 id="lock-title">
        {!state.status?.shared_available && state.status
          ? "The free trial isn't available here"
          : isPaused()
            ? 'The free trial is paused for everyone'
            : 'Free trial limit reached'}
      </h2>
      <p>
        {isPaused()
          ? 'The shared limit is used up for now. Paste your own key to keep going.'
          : `Paste your own key to keep going. The free trial resets in ${left()}.`}
      </p>
      <div class="actions">
        <button type="button" class="btn btn-primary" onClick={() => openDialog('byok')}>
          Use my own key
        </button>
        <DownloadButton class="btn" label="Download my file" usedLabel />
      </div>
      <p class="note">{note()}</p>
    </section>
  );
}

export default function ChatApp() {
  const [menuOpen, setMenuOpen] = createSignal(false);
  onMount(init);

  return (
    <div class="chat" id="chat">
      <header class="site-header chat-header">
        <Tip text="Back to home" below>
          <button type="button" class="icon-btn bare" aria-label="Back to home" onClick={() => setView('home')}>
            <IconBack />
          </button>
        </Tip>
        <span class="wide cursor" onClick={() => setView('home')}>
          <Lockup height={30} />
        </span>
        <span class="narrow cursor"  onClick={() => setView('home')}>
          <Mark size={30} />
        </span>
        <span class="demo-tag">demo</span>
        <span class="spacer" />
        <DownloadButton class="btn btn-primary" tipBelow />
        <div class="menu-wrap">
          <button
            type="button"
            class="btn menu-btn"
            aria-expanded={menuOpen()}
            aria-controls="chat-menu"
            aria-label="Menu"
            onClick={() => setMenuOpen(!menuOpen())}
          >
            <span class="wide">Menu</span>
            <span class="narrow">
              <IconMenu />
            </span>
          </button>
          <Show when={menuOpen()}>
            <Menu onClose={() => setMenuOpen(false)} />
          </Show>
        </div>
      </header>
      <StayNote />
      <div class="chat-body">
        <main class="chat-main">
          <Thread />
          <div class="dock">
            <div class="column">
              <Switch>
                <Match when={state.download === 'working'}>
                  <div class="bar solid" role="status">
                    Preparing your file…
                  </div>
                </Match>
                <Match when={state.download === 'error'}>
                  <div class="bar" role="alert">
                    <span class="grow">The download didn't finish. Your chat is still here.</span>
                    <button
                      type="button"
                      class="btn"
                      onClick={() => {
                        dismissDownloadError();
                        void download();
                      }}
                    >
                      Try again
                    </button>
                  </div>
                </Match>
                <Match when={state.file && state.panel !== 'preview'}>
                  <div class="bar solid">
                    <span class="grow">{fileStale() ? 'Your saved file is older than this chat.' : 'Jobstead.md downloaded.'}</span>
                    <button type="button" class="link" onClick={() => setPanel('preview')}>
                      view
                    </button>
                  </div>
                </Match>
              </Switch>
              <Show when={!locked()} fallback={<LockCard />}>
                <Composer />
              </Show>
              <div class="lines">
                <div>
                  <span>{limitLine(state.status, state.mode, byok()?.model, now())}</span>
                  <Show when={state.mode === 'shared' && !locked()}>
                    <button type="button" class="link" onClick={() => openDialog('byok')}>
                      use my own key
                    </button>
                  </Show>
                </div>
                <div>
                  <span class="wide">
                    {state.mode === 'shared' ? 'sent to the AI provider' : 'sent to your endpoint with your key'}, never stored by us,
                    anonymous counts only
                  </span>
                  <span class="narrow">
                    {state.mode === 'shared' ? 'sent to the AI' : 'sent with your key to your endpoint'}, never stored, anonymous counts
                  </span>
                  <button type="button" class="link" onClick={() => openDialog('data')}>
                    details
                  </button>
                </div>
              </div>
            </div>
          </div>
        </main>
        <Switch>
          <Match when={state.panel === 'preview' && state.file}>
            <Preview />
          </Match>
          <Match when={state.panel === 'tracker'}>
            <TrackerPanel />
          </Match>
        </Switch>
      </div>
      <div class="sr-only" aria-live="polite" aria-atomic="true">
        {state.announce}
      </div>
      <Dialogs />
    </div>
  );
}
