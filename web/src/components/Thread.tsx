import { For, Match, Show, Switch, createEffect, createMemo, createSignal, on } from 'solid-js';
import { extractTags, splitDocs, type DocKind } from '@jobstead/shared';
import { docLabel, docName, printDoc, saveMarkdown } from '../lib/docs';
import { renderMarkdown } from '../lib/markdown';
import { choose, resend, state, type Msg } from '../lib/store';

const FAIL_TEXT = {
  offline: 'Not sent. Check your connection, then resend.',
  dropped: 'Connection lost before the reply finished.',
  provider: "The AI provider didn't respond. Your message is kept.",
  limit: 'Not sent: the free trial limit is reached.',
  key: 'Your endpoint rejected this key. Check it in the menu, then resend.',
} as const;

function FailBox(props: { user: Msg; right?: boolean }) {
  const canResend = () => props.user.fail !== 'limit' || state.mode === 'byok';
  return (
    <div class={`fail${props.right ? ' right' : ''}`} role="alert">
      <span>{FAIL_TEXT[props.user.fail ?? 'provider']}</span>
      <Show when={canResend()}>
        <button type="button" class="btn" disabled={state.busy} onClick={() => resend(props.user.id)}>
          Resend
        </button>
      </Show>
    </div>
  );
}

function Feedback(props: { msgId: string }) {
  const roles = createMemo(() => Object.values(state.roles).filter((r) => r.msgId === props.msgId && r.token));
  return (
    <For each={roles()}>
      {(r) => {
        const label = () => (roles().length > 1 ? ` (${[r.title, r.company].filter(Boolean).join(', ') || r.role})` : '');
        return (
          <Show
            when={!r.choice}
            fallback={
              <p class="recorded">
                Recorded: you {r.choice}.{label()}
              </p>
            }
          >
            <div class="feedback" role="group" aria-label={`Your decision${label()}`}>
              <span>Once you've decided{label()}:</span>
              <button type="button" class="btn" disabled={r.choosing} onClick={() => choose(r.role, 'applied')}>
                I applied
              </button>
              <button type="button" class="btn" disabled={r.choosing} onClick={() => choose(r.role, 'skipped')}>
                I skipped
              </button>
              <Show when={r.choiceError}>
                <span role="alert">Couldn't record that. Try again.</span>
              </Show>
            </div>
          </Show>
        );
      }}
    </For>
  );
}

/** A resume or cover letter from a reply, with its downloads once complete. */
function Doc(props: { kind: DocKind; text: string; ready: boolean; company?: string }) {
  const html = createMemo(() => renderMarkdown(props.text));
  const name = () => docName(props.kind, props.company);
  const [blocked, setBlocked] = createSignal(false);
  return (
    <section class="doc" aria-label={docLabel(props.kind)}>
      <div class="md" innerHTML={html()} />
      <Show when={props.ready}>
        <div class="doc-actions" role="group" aria-label={`Download ${docLabel(props.kind).toLowerCase()}`}>
          <span>{docLabel(props.kind)}:</span>
          <button type="button" class="btn" onClick={() => setBlocked(!printDoc(props.text, name()))}>
            Save as PDF
          </button>
          <button type="button" class="btn" onClick={() => saveMarkdown(props.text, name())}>
            Download .md
          </button>
          <Show when={blocked()}>
            <span role="alert">Your browser blocked the new tab. Allow pop-ups for this page, then try again.</span>
          </Show>
        </div>
      </Show>
    </section>
  );
}

function Assistant(props: { m: Msg }) {
  const parts = createMemo(() => splitDocs(props.m.text));
  // Company from this reply's own tags, for the file name.
  const company = (kind: DocKind) => {
    const event = kind === 'resume' ? 'resume_generated' : 'cover_letter_generated';
    const tags = extractTags(props.m.tags.join('\n')).tags;
    return (tags.find((t) => t.event === event && t.company) ?? tags.find((t) => t.company))?.company;
  };
  return (
    <div class="msg assistant">
      <div class="bubble">
        <span class="sr-only">{props.m.state === 'failed' ? 'Jobstead, incomplete:' : 'Jobstead:'}</span>
        <Switch>
          <Match when={props.m.state === 'streaming' && !props.m.text}>
            <span class="replying">
              Jobstead is replying <span class="caret">▍</span>
            </span>
          </Match>
          <Match when={true}>
            <For each={parts()}>
              {(p) =>
                p.type === 'doc' ? (
                  <Doc kind={p.kind} text={p.text} ready={props.m.state === 'done' && p.closed} company={company(p.kind)} />
                ) : (
                  <div class="md" innerHTML={renderMarkdown(p.text)} />
                )
              }
            </For>
            <Show when={props.m.state === 'streaming'}>
              <span class="caret" aria-hidden="true">
                ▍
              </span>
            </Show>
          </Match>
        </Switch>
      </div>
      <Show when={props.m.state === 'done' && props.m.truncated}>
        <p class="cutoff">This reply hit the length limit and was cut off. Ask Jobstead to continue.</p>
      </Show>
      <Show when={props.m.state === 'done'}>
        <Feedback msgId={props.m.id} />
      </Show>
    </div>
  );
}

function User(props: { m: Msg }) {
  return (
    <div class={`msg user${props.m.state === 'not_sent' ? ' not-sent' : ''}`}>
      <div class="bubble">
        <span class="sr-only">You:</span>
        {props.m.text}
        <For each={props.m.attachments ?? []}>{(a) => <span class="att">{a.name}</span>}</For>
      </div>
      <Show when={props.m.state === 'not_sent'}>
        <span class="tagline">Not sent</span>
      </Show>
    </div>
  );
}

export default function Thread() {
  let el!: HTMLDivElement;
  let pinned = true;
  const last = () => {
    const m = state.messages[state.messages.length - 1];
    return `${state.messages.length}:${m?.text.length ?? 0}:${m?.state}`;
  };
  // Stay pinned to the newest content unless the user has scrolled up.
  createEffect(
    on(last, () => {
      if (pinned) queueMicrotask(() => (el.scrollTop = el.scrollHeight));
    }),
  );
  createEffect(on(() => state.messages.length, (n, prev) => n > (prev ?? 0) && state.messages[n - 1]?.role === 'user' && (pinned = true)));

  return (
    <div
      class="thread"
      ref={el}
      onScroll={() => (pinned = el.scrollHeight - el.scrollTop - el.clientHeight < 60)}
      aria-label="Conversation"
      role="region"
      tabIndex={0}
    >
      <div class="column">
        <Show
          when={state.messages.length}
          fallback={
            <div class="empty-state">
              <h2>
                <span class="hash">##</span> Paste a job posting and your resume.
              </h2>
              <p>Jobstead checks the fit first. Tailoring comes after, if you want it.</p>
            </div>
          }
        >
          <For each={state.messages}>
            {(m, i) => (
              <>
                {m.role === 'user' ? <User m={m} /> : <Assistant m={m} />}
                <Show when={m.role === 'user' && m.state === 'failed' && m.fail !== 'dropped'}>
                  <FailBox user={m} right={m.fail === 'offline'} />
                </Show>
                <Show when={m.role === 'assistant' && m.state === 'failed'}>
                  <FailBox user={state.messages[i() - 1]} />
                </Show>
              </>
            )}
          </For>
        </Show>
      </div>
    </div>
  );
}
