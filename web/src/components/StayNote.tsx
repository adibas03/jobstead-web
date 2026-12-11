import { Show } from 'solid-js';
import { fileStale, started, state } from '../lib/store';

/** Don't-refresh notice (UI-SPEC §4). Not dismissible; shown once the thread holds any message. */
export default function StayNote() {
  const text = () => {
    if (state.file && !fileStale()) return 'Refreshing this page clears the chat. Your saved file stays in your downloads.';
    if (started()) return "Don't refresh or close this page: your chat isn't saved. Download your file to keep it.";
    return "Don't refresh or close this page: your chat isn't saved.";
  };
  return (
    <Show when={state.messages.length > 0}>
      <div class="stay-note" role="note">
        {text()}
      </div>
    </Show>
  );
}
