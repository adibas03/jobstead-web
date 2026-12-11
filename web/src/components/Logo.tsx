import { WORDMARK } from './wordmark';

/** "Growing file" logo, inlined so it follows the theme toggle. Cursor takes the accent. */
export function Mark(props: { size: number }) {
  return (
    <svg class="logo" width={props.size} height={props.size} viewBox="0 0 64 64" role="img" aria-label="Jobstead">
      <path d="M12,18 H52 M12,32 H52 M12,46 H28" fill="none" stroke="currentColor" stroke-width="6" stroke-linecap="round" />
      <path class="cursor" d="M38,41 h6 v10 h-6 Z" stroke-width="6" stroke-linejoin="round" />
    </svg>
  );
}

export function Lockup(props: { height: number }) {
  return (
    <svg class="logo" height={props.height} width={(props.height * 286) / 64} viewBox="0 0 286 64" role="img" aria-label="Jobstead">
      <g transform="translate(0,4) scale(0.875)">
        <path d="M12,18 H52 M12,32 H52 M12,46 H28" fill="none" stroke="currentColor" stroke-width="6" stroke-linecap="round" />
        <path class="cursor" d="M38,41 h6 v10 h-6 Z" stroke-width="6" stroke-linejoin="round" />
      </g>
      <path fill="currentColor" d={WORDMARK} />
    </svg>
  );
}
