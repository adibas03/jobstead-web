/**
 * Downloads for a resume or cover letter shown in a reply. Everything happens
 * in the browser: nothing is sent anywhere.
 */
import type { DocKind } from '@jobstead/shared';
import { renderMarkdown } from './markdown';

const LABEL: Record<DocKind, string> = { resume: 'Resume', cover_letter: 'Cover letter' };
export const docLabel = (kind: DocKind) => LABEL[kind];

/** "Resume - Canonical", safe as a file name on every OS. */
export function docName(kind: DocKind, company?: string): string {
  const c = company
    ?.replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
  return c ? `${LABEL[kind]} - ${c}` : LABEL[kind];
}

export function saveMarkdown(text: string, name: string) {
  const url = URL.createObjectURL(new Blob([text + '\n'], { type: 'text/markdown;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `${name}.md`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

const PRINT_CSS = `
@page { margin: 16mm 16mm; }
html { color: #111; background: #fff; }
body { margin: 0 auto; max-width: 780px; padding: 24px; font: 10.5pt/1.45 'IBM Plex Sans', system-ui, -apple-system, 'Segoe UI', Arial, sans-serif; }
h1 { font-size: 20pt; margin: 0 0 4px; }
h2 { font-size: 12.5pt; margin: 16px 0 6px; padding-bottom: 2px; border-bottom: 1px solid #bbb; }
h3, h4 { font-size: 11pt; margin: 10px 0 4px; }
p, ul, ol { margin: 0 0 8px; }
ul, ol { padding-left: 20px; }
li { margin: 2px 0; }
a { color: inherit; }
hr { border: 0; border-top: 1px solid #bbb; margin: 12px 0; }
h2, h3 { break-after: avoid; }
li { break-inside: avoid; }
@media print { body { padding: 0; max-width: none; } }
`;

/**
 * Open the document on its own page and bring up the print dialog, where the
 * user can choose "Save as PDF". The page title becomes the suggested file name.
 */
export function printDoc(text: string, name: string): boolean {
  const w = window.open('', '_blank');
  if (!w) return false;
  w.document.write(
    `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(name)}</title><style>${PRINT_CSS}</style></head><body>${renderMarkdown(text)}</body></html>`,
  );
  w.document.close();
  w.focus();
  // Let layout settle before printing (needed on mobile browsers).
  setTimeout(() => w.print(), 250);
  return true;
}
