interface ImportMetaEnv {
  readonly PUBLIC_PROXY_URL?: string;
  readonly PUBLIC_COUNTERS_URL?: string;
  readonly PUBLIC_REPO_URL?: string;
  readonly PUBLIC_WEB_REPO_URL?: string;
  readonly PUBLIC_THEME_DEFAULT?: 'system' | 'light' | 'dark';
}
interface ImportMeta {
  readonly env: ImportMetaEnv;
}

declare module 'mammoth/mammoth.browser.js' {
  const mammoth: { extractRawText(o: { arrayBuffer: ArrayBuffer }): Promise<{ value: string }> };
  export default mammoth;
}

// pdfmake's built-in PDF font metrics (Helvetica, Courier): no font files.
declare module 'pdfmake/build/standard-fonts/*' {
  const container: unknown;
  export default container;
}
