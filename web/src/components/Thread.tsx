import { For, Match, Show, Switch, createEffect, createMemo, on } from 'solid-js';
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

function Assistant(props: { m: Msg }) {
  const html = createMemo(() => renderMarkdown(props.m.text));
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
            <div class="md" innerHTML={html()} />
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
        <Show when={props.m.attachment}>
          <span class="att">{props.m.attachment!.name}</span>
        </Show>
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
