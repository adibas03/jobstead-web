import { onMount } from 'solid-js';
import { init, setView, state } from '../lib/store';

export default function HomeCta() {
  onMount(init);
  return (
    <a class="btn btn-primary" href="#chat" onClick={(e) => (e.preventDefault(), setView('chat'))}>
      {state.messages.length ? 'Return to your chat' : 'Try Jobstead now'} →
    </a>
  );
}
