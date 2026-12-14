/**
 * Downloads and copies for a resume or cover letter shown in a reply.
 * Everything happens in the browser: nothing is sent anywhere. The Word and
 * PDF libraries are large, so each loads only when its button is pressed.
 */
import type { DocKind } from '@jobstead/shared';
import type { TDocumentDefinitions } from 'pdfmake/interfaces';
import { parse, title, toPlainText } from './export/tree';

const LABEL: Record<DocKind, string> = { resume: 'Resume', cover_letter: 'Cover letter' };
export const docLabel = (kind: DocKind) => LABEL[kind];

export interface DocFile {
  /** File name without extension: "Anthony-Adegbemi-Resume-KOR-Protocol". */
  base: string;
  /** Document title: "Anthony Adegbemi - Resume - KOR Protocol". */
  title: string;
  author?: string;
}

const clean = (s: string) =>
  s
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);

/** Name the file from the document's first heading and the company in the reply's tags, when there are any. */
export function docFile(markdown: string, kind: DocKind, company?: string): DocFile {
  const author = title(parse(markdown));
  const parts = [author, LABEL[kind], company].map((p) => (p ? clean(p) : '')).filter(Boolean);
  return {
    base: parts.join(' ').replace(/ /g, '-'),
    title: parts.join(' - '),
    author: author ? clean(author) : undefined,
  };
}

function save(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export async function downloadDocx(markdown: string, file: DocFile) {
  const [{ Packer }, { docxDocument }] = await Promise.all([import('docx'), import('./export/docx')]);
  const blob = await Packer.toBlob(docxDocument(parse(markdown), file));
  save(blob, `${file.base}.docx`);
}

interface BrowserPdfMake {
  addFontContainer(c: unknown): void;
  createPdf(d: TDocumentDefinitions): { getBlob(): Promise<Blob> };
}
let pdfMake: Promise<BrowserPdfMake> | null = null;
function loadPdfMake() {
  pdfMake ??= (async () => {
    const [m, helvetica, courier] = await Promise.all([
      import('pdfmake/build/pdfmake'),
      // PDF's built-in fonts: metrics only, no font files to download.
      import('pdfmake/build/standard-fonts/Helvetica'),
      import('pdfmake/build/standard-fonts/Courier'),
    ]);
    const pm = ((m as { default?: unknown }).default ?? m) as BrowserPdfMake;
    for (const f of [helvetica, courier]) pm.addFontContainer((f as { default?: unknown }).default ?? f);
    return pm;
  })().catch((e) => {
    pdfMake = null;
    throw e;
  });
  return pdfMake;
}

export async function downloadPdf(markdown: string, file: DocFile) {
  const [pm, { pdfDefinition }] = await Promise.all([loadPdfMake(), import('./export/pdf')]);
  const blob = await pm.createPdf(pdfDefinition(parse(markdown), file)).getBlob();
  save(blob, `${file.base}.pdf`);
}

export const plainText = (markdown: string) => toPlainText(parse(markdown));

export async function copy(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
