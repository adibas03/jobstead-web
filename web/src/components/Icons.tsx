/** Simple 2px-stroke icons, square caps (UI-SPEC §5). Decorative: names come from the buttons. */
const I = (props: { d: string }) => (
  <svg class="ico" viewBox="0 0 24 24" aria-hidden="true">
    <path d={props.d} />
  </svg>
);
export const IconBack = () => <I d="M19 12H5M11 6l-6 6 6 6" />;
export const IconMenu = () => <I d="M4 7h16M4 12h16M4 17h16" />;
export const IconClose = () => <I d="M6 6l12 12M18 6L6 18" />;
export const IconSend = () => <I d="M5 12h14M13 6l6 6-6 6" />;
export const IconAttach = () => <I d="M20 11.5l-7.8 7.8a5 5 0 01-7.1-7.1l8.5-8.5a3.3 3.3 0 014.7 4.7L9.8 16.9a1.7 1.7 0 01-2.4-2.4L15 7" />;
export const IconMic = () => <I d="M12 3a3 3 0 00-3 3v6a3 3 0 006 0V6a3 3 0 00-3-3zM5 11a7 7 0 0014 0M12 18v3" />;
export const IconEye = () => <I d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12zM12 9a3 3 0 100 6 3 3 0 000-6z" />;
export const IconEyeOff = () => (
  <I d="M2 12s3.5-7 10-7c2 0 3.7.7 5.1 1.6M22 12s-3.5 7-10 7c-2 0-3.7-.7-5.1-1.6M9.9 9.9a3 3 0 004.2 4.2M3 3l18 18" />
);
export const IconMoon = () => <I d="M20 14.5A8 8 0 019.5 4 8 8 0 1020 14.5z" />;
export const IconSun = () => <I d="M12 8a4 4 0 100 8 4 4 0 000-8zM12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />;
/** A page with a down arrow: save a file. */
export const IconDownload = () => <I d="M14 3H6v18h12V7l-4-4zM14 3v4h4M12 10v7M9 14l3 3 3-3" />;
/** Two sheets: copy to the clipboard. */
export const IconCopy = () => <I d="M9 9h11v11H9zM5 15H4V4h11v1" />;
