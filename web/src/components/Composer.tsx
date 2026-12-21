import { For, Show, createSignal, onCleanup, onMount } from 'solid-js';
import { ACCEPT, ACCEPT_LABEL, AttachmentError, MAX_FILES, fitsWith, isAccepted, readAttachment } from '../lib/files';
import { addAttachment, removeAttachment, say, send, setDraft, state } from '../lib/store';
import { IconAttach, IconClose, IconMic, IconSend } from './Icons';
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

/** Clipboard images arrive with a generic name ("image.png"), so each gets its own. */
let pastedCount = 0;
const renamePasted = (f: File) =>
  f.type.startsWith('image/') && (!f.name || /^image\.\w+$/i.test(f.name))
    ? new File([f], `pasted-image-${++pastedCount}.${f.type.split('/')[1] === 'jpeg' ? 'jpg' : f.type.split('/')[1]}`, { type: f.type })
    : f;

const hasFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files');

export default function Composer() {
  let input!: HTMLTextAreaElement;
  let fileInput!: HTMLInputElement;
  const [fileError, setFileError] = createSignal('');
  const [reading, setReading] = createSignal(false);
  const [listening, setListening] = createSignal(false);
  const [dragging, setDragging] = createSignal(false);
  const Speech = SpeechCtor();
  let rec: Rec | null = null;
  let base = '';

  const canSend = () => (!!state.draft.trim() || state.attachments.length > 0) && !state.busy && !reading();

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

  /**
   * Picked, pasted or dropped files all come through here. They are read one
   * by one; a file that fails is reported and the rest still attach.
   */
  const attach = async (files: File[]) => {
    if (!files.length) return;
    if (reading()) return setFileError('Still reading the last files. Try again in a moment.');
    setFileError('');
    const errors: string[] = [];
    const added: string[] = [];
    const unsupported = (name: string) => `${name} isn't supported. Attach a ${ACCEPT_LABEL} file.`;
    setReading(true);
    for (const file of files) {
      if (state.attachments.length >= MAX_FILES) {
        errors.push(`You can attach up to ${MAX_FILES} files per message.`);
        break;
      }
      if (state.attachments.some((a) => a.name === file.name)) continue; // same file picked twice
      if (!isAccepted(file)) {
        errors.push(unsupported(file.name));
        continue;
      }
      try {
        const a = await readAttachment(file);
        if (!fitsWith(state.attachments, a)) {
          errors.push(`${file.name} would make this message too large. Send it in its own message.`);
          continue;
        }
        addAttachment(a);
        added.push(file.name);
      } catch (e) {
        errors.push(e instanceof AttachmentError && e.message !== 'type' ? e.message : unsupported(file.name));
      }
    }
    setReading(false);
    setFileError(errors.join(' '));
    if (added.length) say(`${added.join(', ')} attached.`);
  };

  const pick = (list: FileList | null) => {
    const files = [...(list ?? [])];
    fileInput.value = '';
    void attach(files);
  };

  // Paste: text stays text. Files attach only when the clipboard holds no
  // text, because Word, Docs and some pages put a picture of copied text
  // alongside the text itself.
  const paste = (e: ClipboardEvent) => {
    const cd = e.clipboardData;
    if (!cd?.files.length || cd.getData('text/plain').trim()) return;
    e.preventDefault();
    void attach([...cd.files].map(renamePasted));
  };

  const drop = (e: DragEvent) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    setDragging(false);
    void attach([...(e.dataTransfer?.files ?? [])]);
  };

  // A file dropped anywhere else on the page would make the browser open it
  // and lose the conversation, so those drops are swallowed.
  onMount(() => {
    const guard = (e: DragEvent) => hasFiles(e) && e.preventDefault();
    window.addEventListener('dragover', guard);
    window.addEventListener('drop', guard);
    onCleanup(() => {
      window.removeEventListener('dragover', guard);
      window.removeEventListener('drop', guard);
    });
  });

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
          <Tip text="Dismiss">
            <button type="button" class="icon-btn bare" aria-label="Dismiss" onClick={() => setFileError('')}>
              <IconClose />
            </button>
          </Tip>
        </div>
      </Show>
      <div
        class={`composer${dragging() ? ' dragging' : ''}`}
        onDragEnter={(e) => hasFiles(e) && setDragging(true)}
        onDragOver={(e) => {
          if (!hasFiles(e)) return;
          e.preventDefault();
          if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
        }}
        onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setDragging(false)}
        onDrop={drop}
      >
        <Show when={state.attachments.length || reading()}>
          <div class="chips">
            <For each={state.attachments}>
              {(a, i) => (
                <span class="chip">
                  {a.name}
                  <button type="button" aria-label={`Remove ${a.name}`} onClick={() => removeAttachment(i())}>
                    ×
                  </button>
                </span>
              )}
            </For>
            <Show when={reading()}>
              <span class="chip">Reading files…</span>
            </Show>
          </div>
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
            onPaste={paste}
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
          <input ref={fileInput} type="file" accept={ACCEPT} multiple hidden onChange={(e) => pick(e.currentTarget.files)} />
          <Tip text="Attach files (or paste or drop them here)">
            <button
              type="button"
              class="icon-btn bare"
              aria-label="Attach files"
              disabled={reading() || state.attachments.length >= MAX_FILES}
              onClick={() => fileInput.click()}
            >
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

