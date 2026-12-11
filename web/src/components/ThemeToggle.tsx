import { theme, toggleTheme } from '../lib/theme';
import { IconMoon, IconSun } from './Icons';
import { Tip } from './Tip';

/** Shows the mode it switches TO: moon in day mode, sun in night mode. */
export default function ThemeToggle(props: { below?: boolean }) {
  const label = () => (theme() === 'dark' ? 'Day mode' : 'Night mode');
  return (
    <Tip text={label()} below={props.below ?? true} end>
      <button type="button" class="icon-btn" aria-label={label()} onClick={toggleTheme}>
        {theme() === 'dark' ? <IconSun /> : <IconMoon />}
      </button>
    </Tip>
  );
}
