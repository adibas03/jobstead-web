import { createSignal } from 'solid-js';
import { ls } from './storage';

export type Theme = 'light' | 'dark';
const KEY = 'jobstead.theme';

const mq = () => (typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null);

function effective(): Theme {
  const set = document.documentElement.dataset.theme;
  if (set === 'light' || set === 'dark') return set;
  return mq()?.matches ? 'dark' : 'light';
}

const [theme, setThemeSignal] = createSignal<Theme>(typeof document === 'undefined' ? 'light' : effective());
export { theme };

if (typeof document !== 'undefined') {
  // Following the OS until the user picks: keep the signal in step.
  mq()?.addEventListener('change', () => setThemeSignal(effective()));
}

/** Toggle overrides the OS and persists (applied before first paint by Base.astro). */
export function toggleTheme() {
  const next: Theme = effective() === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  ls.set(KEY, next);
  setThemeSignal(next);
}
