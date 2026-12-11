import { createSignal, type JSX } from 'solid-js';

/**
 * Tooltip on hover and keyboard focus; Escape hides it until the pointer or
 * focus leaves (UI-SPEC §4 Composer). `open` forces it visible (e.g. on tap).
 */
export function Tip(props: { text: string; children: JSX.Element; below?: boolean; end?: boolean; open?: boolean }) {
  const [hidden, setHidden] = createSignal(false);
  return (
    <span
      class="tip-wrap"
      data-tip-hidden={hidden() ? '' : undefined}
      data-tip-open={props.open ? '' : undefined}
      onKeyDown={(e) => e.key === 'Escape' && setHidden(true)}
      onMouseLeave={() => setHidden(false)}
      onFocusOut={() => setHidden(false)}
    >
      {props.children}
      {props.text && (
        <span class={`tip${props.below ? ' below' : ''}${props.end ? ' end' : ''}`} aria-hidden="true">
          {props.text}
        </span>
      )}
    </span>
  );
}
