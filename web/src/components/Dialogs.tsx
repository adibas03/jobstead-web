import { For, Match, Show, Switch, createEffect, createSignal, type JSX } from 'solid-js';
import { fetchModels } from '../lib/api';
import { BLANK_FILE_URL, PRIVACY_URL } from '../lib/config';
import { until } from '../lib/copy';
import {
  agreeConsent,
  byok,
  cancelConsent,
  closeDialog,
  needConsent,
  now,
  openDialog,
  removeKey,
  state,
  useOwnKey,
} from '../lib/store';
import { IconClose, IconEye, IconEyeOff } from './Icons';

/**
 * Native <dialog> with showModal(): the rest of the page becomes inert (focus
 * is trapped), Escape closes it, and focus returns to the trigger on close.
 * Backdrop clicks also close it.
 */
function Modal(props: { open: boolean; title: string; onClose: () => void; children: JSX.Element; footer?: JSX.Element; closeButton?: boolean }) {
  let dlg!: HTMLDialogElement;
  let opener: Element | null = null;
  createEffect(() => {
    if (props.open && !dlg.open) {
      opener = document.activeElement;
      dlg.showModal();
    } else if (!props.open && dlg.open) {
      dlg.close();
    }
  });
  const id = `dlg-${props.title.replace(/\W+/g, '-').toLowerCase()}`;
  return (
    <dialog
      ref={dlg}
      class="dlg"
      aria-labelledby={id}
      onCancel={(e) => {
        e.preventDefault();
        props.onClose();
      }}
      onClose={() => (opener as HTMLElement | null)?.focus?.()}
      onClick={(e) => e.target === dlg && props.onClose()}
    >
      <div class="dlg-head">
        <h2 id={id}>
          <span class="hash">##</span> {props.title}
        </h2>
        <Show when={props.closeButton !== false}>
          <button type="button" class="icon-btn bare" aria-label="Close" onClick={props.onClose}>
            <IconClose />
          </button>
        </Show>
      </div>
      <div class="dlg-body">{props.children}</div>
      <Show when={props.footer}>
        <div class="dlg-foot">{props.footer}</div>
      </Show>
    </dialog>
  );
}

/** Shared copy for the consent gate and the data notice (brief §8, UI-SPEC). */
function DataCopy(props: { browser?: boolean }) {
  return (
    <>
      <h3>Passed through to the AI</h3>
      <p>
        Your messages and uploads, and your key if you use your own, go through this app's server to the selected AI provider to
        answer your request. The operator is only a transient data processor for them, safeguarded by never storing them and
        keeping anonymous totals only. The provider's own terms apply there.
      </p>
      <h3>Never stored by us</h3>
      <p>Messages, uploaded documents, resumes, profiles and keys are never stored, logged or retained by this app.</p>
      <h3>Counted, anonymously</h3>
      <p>
        Only anonymous totals are kept: country (nothing smaller), job level band, and counts of jobs reviewed, skipped and applied
        to, and of documents generated and downloaded. Nothing identifies you.
      </p>
      <h3>Your downloaded file</h3>
      <p>
        The AI generates Jobstead.md from this conversation. It includes the profile, applications and other details you shared.
        Getting that copy is the point of this demo.
      </p>
      <Show when={props.browser}>
        <h3>Kept in your browser</h3>
        <p>Your theme, your consent choice and the tracker, if you turn it on, stay on this device.</p>
      </Show>
      <p style={{ 'margin-top': '14px' }}>
        <a href={PRIVACY_URL} target="_blank" rel="noopener noreferrer">
          Read PRIVACY.md
        </a>
      </p>
    </>
  );
}

function ConsentDialog() {
  const [ticked, setTicked] = createSignal(false);
  createEffect(() => state.dialog === 'consent' && setTicked(false));
  return (
    <Modal
      open={state.dialog === 'consent'}
      title="Before anything is sent"
      onClose={cancelConsent}
      closeButton={false}
      footer={
        <>
          <button type="button" class="btn" onClick={cancelConsent}>
            Not now
          </button>
          <button type="button" class="btn btn-primary" disabled={!ticked()} onClick={agreeConsent}>
            Agree and continue
          </button>
        </>
      }
    >
      <DataCopy />
      <label class="check" style={{ 'margin-top': '10px' }}>
        <input type="checkbox" checked={ticked()} onChange={(e) => setTicked(e.currentTarget.checked)} />
        I understand and agree to this processing.
      </label>
    </Modal>
  );
}

function DataDialog() {
  return (
    <Modal open={state.dialog === 'data'} title="What happens to your data" onClose={closeDialog}>
      <DataCopy browser />
      <div style={{ height: '16px' }} />
    </Modal>
  );
}

// Own-key form state lives at module level so it survives the consent detour.
const PRESETS = [
  // Anthropic's OpenAI-compatible endpoint; the proxy appends /chat/completions and /models.
  ['Claude', 'https://api.anthropic.com/v1'],
  ['OpenAI', 'https://api.openai.com/v1'],
  // Google's OpenAI-compatible endpoint for Gemini.
  ['Gemini', 'https://generativelanguage.googleapis.com/v1beta/openai'],
  ['OpenRouter', 'https://openrouter.ai/api/v1'],
] as const;
const [baseUrl, setBaseUrl] = createSignal<string>(PRESETS[0][1]);
const [key, setKey] = createSignal('');
const [model, setModel] = createSignal('');
const [models, setModels] = createSignal<'idle' | 'manual' | string[]>('idle');
const [finding, setFinding] = createSignal(false);
const [keyError, setKeyError] = createSignal('');
const [showKey, setShowKey] = createSignal(false);

/** A new endpoint invalidates the model chosen for the old one, so the
 *  user picks again (and "Use this key" stays off until they do). */
function changeBaseUrl(url: string) {
  if (url === baseUrl()) return;
  setBaseUrl(url);
  setModels('idle');
  setModel('');
  setKeyError('');
}

async function findModels() {
  if (!baseUrl() || !key() || finding()) return;
  if (needConsent(() => (openDialog('byok'), void findModels()))) return;
  // A retry from the manual state keeps the typed model and the field on
  // screen; only the notice changes while it runs.
  setFinding(true);
  setKeyError('');
  const base = baseUrl();
  // The user may switch endpoint while this runs; drop a stale answer.
  const stale = () => baseUrl() !== base;
  try {
    const list = await fetchModels({ baseUrl: base, key: key() });
    if (stale()) return;
    if (list?.length) {
      setModels(list);
      if (!list.includes(model())) setModel(list[0]);
    } else setModels('manual');
  } catch (e) {
    if (stale()) return;
    setModels('idle');
    setKeyError((e as { message?: string }).message ?? 'That endpoint could not be reached.');
  } finally {
    setFinding(false);
  }
}

function ByokDialog() {
  createEffect(() => {
    if (state.dialog !== 'byok') return;
    setShowKey(false); // always reopen with the key masked
    const k = byok();
    if (k) {
      setBaseUrl(k.baseUrl);
      setKey(k.key);
      setModel(k.model);
    }
  });
  const ready = () => !!baseUrl().trim() && !!key().trim() && !!model().trim();
  return (
    <Modal
      open={state.dialog === 'byok'}
      title="Use your own key"
      onClose={closeDialog}
      footer={
        <>
          <Show when={byok()}>
            <button type="button" class="btn left" onClick={removeKey}>
              Remove key
            </button>
          </Show>
          <button type="button" class="btn" onClick={closeDialog}>
            Cancel
          </button>
          <button
            type="button"
            class="btn btn-primary"
            disabled={!ready()}
            onClick={() => useOwnKey({ baseUrl: baseUrl().trim(), key: key().trim(), model: model().trim() })}
          >
            Use this key
          </button>
        </>
      }
    >
      <p>Any OpenAI-compatible endpoint. No limits from us; your provider bills you.</p>
      <div class="field">
        <label for="byok-base">Base URL</label>
        <div class="presets">
          <For each={PRESETS}>
            {([name, url]) => (
              <button
                type="button"
                class="btn"
                aria-pressed={baseUrl() === url}
                onClick={() => changeBaseUrl(url)}
              >
                {name}
              </button>
            )}
          </For>
        </div>
        <input
          id="byok-base"
          type="url"
          inputmode="url"
          autocomplete="off"
          spellcheck={false}
          value={baseUrl()}
          onInput={(e) => changeBaseUrl(e.currentTarget.value)}
        />
      </div>
      <div class="field">
        <label for="byok-key">API key</label>
        <div class="with-action">
          <input
            id="byok-key"
            type={showKey() ? 'text' : 'password'}
            autocomplete="off"
            autocapitalize="off"
            spellcheck={false}
            value={key()}
            onInput={(e) => {
              setKey(e.currentTarget.value);
              setKeyError('');
            }}
          />
          <button
            type="button"
            class="icon-btn"
            aria-label="Show API key"
            aria-controls="byok-key"
            aria-pressed={showKey()}
            onClick={() => setShowKey((v) => !v)}
          >
            <Show when={showKey()} fallback={<IconEye />}>
              <IconEyeOff />
            </Show>
          </button>
        </div>
      </div>
      <div class="field">
        <Switch>
          <Match when={Array.isArray(models())}>
            <label for="byok-model">Model</label>
            <select id="byok-model" value={model()} onChange={(e) => setModel(e.currentTarget.value)}>
              <For each={models() as string[]}>{(m) => <option value={m}>{m}</option>}</For>
            </select>
            <span class="hint">Listed by your endpoint.</span>
          </Match>
          <Match when={models() === 'manual'}>
            <label for="byok-model">Model</label>
            <input id="byok-model" autocomplete="off" spellcheck={false} value={model()} onInput={(e) => setModel(e.currentTarget.value)} />
            <div class="bar" role="status">
              <Show when={!finding()} fallback={<span class="grow">Finding models…</span>}>
                <span class="grow">This endpoint didn't return a model list. 
                  <button type="button" class="link" onClick={findModels}>
                  Retry
                  </button>, or type the model name.
                </span>    
              </Show>
            </div>
          </Match>
          <Match when={true}>
            <span class="lbl">Model</span>
            <div>
              <button type="button" class="btn" disabled={!baseUrl() || !key() || finding()} onClick={findModels}>
                {finding() ? 'Finding models…' : 'Find models at this endpoint'}
              </button>
            </div>
          </Match>
        </Switch>
        <Show when={keyError()}>
          <div class="bar" role="alert">
            <span class="grow">{keyError()}</span>
          </div>
        </Show>
      </div>
      <p class="small" style={{ 'margin-top': '14px' }}>
        Your key goes with each request through our server to your endpoint. It is never stored, logged or reused. Closing this tab
        forgets it.
      </p>
    </Modal>
  );
}

function BlockedDialog() {
  const used = () => state.blocked === 'used';
  return (
    <Modal
      open={state.dialog === 'blocked'}
      title={used() ? 'You have used this download' : 'Download is paused'}
      onClose={closeDialog}
      footer={
        <>
          <a class="btn" href={BLANK_FILE_URL} target="_blank" rel="noopener noreferrer">
            Get the blank file from GitHub
          </a>
          <button type="button" class="btn btn-primary" onClick={() => openDialog('byok')}>
            Use my own key
          </button>
        </>
      }
    >
      <p>
        {used()
          ? `After the limit, one download is available until the reset in ${until(state.status?.window_ends_at, now())}. Your earlier copy is in your downloads. With your own key you can download again now.`
          : 'The shared trial is paused for everyone, and the download uses the AI. Add your own key to download your file now.'}
      </p>
    </Modal>
  );
}

export default function Dialogs() {
  return (
    <>
      <ConsentDialog />
      <DataDialog />
      <ByokDialog />
      <BlockedDialog />
    </>
  );
}
