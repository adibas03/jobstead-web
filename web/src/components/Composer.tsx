import { Show, createSignal, onCleanup } from 'solid-js';
import { ACCEPT, ACCEPT_LABEL, AttachmentError, isAccepted, readAttachment } from '../lib/files';
import { say, send, setAttachment, setDraft, state } from '../lib/store';
import { IconAttach, IconMic, IconSend } from './Icons';
import { Tip } from './Tip';

/* Web Speech API: progressive enhancement. The mic only renders if it exists. */
type Rec = {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  start(): void;
  stop(): void;
  onresult: ((e: { resultIndex: number; results: ArrayLike<{ 0: { transcript: string }; isFinal: boolean }> }) => void) | null;
  onend: (() => void) | null;
  onerror: (() => void) | null;
};
const SpeechCtor = (): (new () => Rec) | undefined =>
  typeof window === 'undefined'
    ? undefined
    : ((window as unknown as Record<string, unknown>).SpeechRecognition ??
        (window as unknown as Record<string, unknown>).webkitSpeechRecognition) as (new () => Rec) | undefined;

export default function Composer() {
  let input!: HTMLTextAreaElement;
  let fileInput!: HTMLInputElement;
  const [fileError, setFileError] = createSignal('');
  const [reading, setReading] = createSignal(false);
  const [listening, setListening] = createSignal(false);
  const Speech = SpeechCtor();
  let rec: Rec | null = null;
  let base = '';

  const canSend = () => (!!state.draft.trim() || !!state.attachment) && !state.busy && !reading();

  const grow = () => {
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight, window.innerHeight * 0.4)}px`;
  };

  const submit = () => {
    if (!canSend()) return;
    rec?.stop();
    send();
    queueMicrotask(grow);
  };

  const pick = async (file: File | undefined) => {
    fileInput.value = '';
    if (!file) return;
    setFileError('');
    if (!isAccepted(file)) {
      setFileError(`${file.name} isn't supported. Attach a ${ACCEPT_LABEL} file.`);
      return;
    }
    setReading(true);
    try {
      setAttachment(await readAttachment(file));
      say(`${file.name} attached.`);
    } catch (e) {
      setFileError(e instanceof AttachmentError && e.message !== 'type' ? e.message : `${file.name} isn't supported. Attach a ${ACCEPT_LABEL} file.`);
    } finally {
      setReading(false);
    }
  };

  const toggleMic = () => {
    if (!Speech) return;
    if (listening()) return rec?.stop();
    rec = new Speech();
    rec.lang = document.documentElement.lang || 'en';
    rec.interimResults = true;
    rec.continuous = true;
    base = state.draft ? state.draft.replace(/\s*$/, ' ') : '';
    let finals = '';
    rec.onresult = (e) => {
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) finals += r[0].transcript;
        else interim += r[0].transcript;
      }
      setDraft(base + finals + interim);
      grow();
    };
    rec.onend = rec.onerror = () => {
      setListening(false);
      rec = null;
    };
    rec.start();
    setListening(true);
    say('Listening.');
  };
  onCleanup(() => rec?.stop());

  return (
    <div>
      <Show when={fileError()}>
        <div class="bar" role="alert">
          <span class="grow">{fileError()}</span>
          <button type="button" class="link" onClick={() => setFileError('')}>
            dismiss
          </button>
        </div>
      </Show>
      <div class="composer">
        <Show when={state.attachment}>
          {(a) => (
            <span class="chip">
              {a().name}
              <button type="button" aria-label={`Remove ${a().name}`} onClick={() => setAttachment(null)}>
                ×
              </button>
            </span>
          )}
        </Show>
        <Show when={reading()}>
          <span class="chip">Reading file…</span>
        </Show>
        <div class="row">
          <span class="prompt" aria-hidden="true">
            &gt;
          </span>
          <label for="composer-input" class="sr-only">
            Message Jobstead
          </label>
          <textarea
            id="composer-input"
            ref={input}
            rows={2}
            value={state.draft}
            placeholder={listening() ? 'Listening…' : state.messages.length ? 'Ask, or paste another posting' : 'Paste a job posting, or attach it'}
            onInput={(e) => {
              setDraft(e.currentTarget.value);
              grow();
            }}
            onKeyDown={(e) => {
              // Enter adds a newline. Ctrl/Cmd + Enter sends.
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                submit();
              }
            }}
          />
        </div>
        <div class="tools">
          <input ref={fileInput} type="file" accept={ACCEPT} hidden onChange={(e) => pick(e.currentTarget.files?.[0])} />
          <Tip text="Attach a file">
            <button type="button" class="icon-btn bare" aria-label="Attach a file" onClick={() => fileInput.click()}>
              <IconAttach />
            </button>
          </Tip>
          <Show when={Speech}>
            <Tip text={listening() ? 'Stop listening' : 'Speak your message'}>
              <button
                type="button"
                class="icon-btn bare"
                aria-label={listening() ? 'Stop listening' : 'Speak your message'}
                aria-pressed={listening()}
                onClick={toggleMic}
              >
                <IconMic />
              </button>
            </Tip>
            <Show when={listening()}>
              <span class="listening">listening</span>
            </Show>
          </Show>
          <span class="grow" />
          <Tip text="Send (Ctrl/Cmd + Enter)" end>
            <button type="button" class="icon-btn btn-primary send" aria-label="Send (Ctrl/Cmd + Enter)" disabled={!canSend()} onClick={submit}>
              <IconSend />
            </button>
          </Tip>
        </div>
      </div>
    </div>
  );
}

