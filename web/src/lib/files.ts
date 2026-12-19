/**
 * Attachments (brief §7): documents, markdown and images only. Everything is
 * read in the browser and sent with the message to the AI. Nothing is
 * uploaded anywhere else or stored. PDF and DOCX text extraction libraries
 * are loaded only when such a file is attached, so they cost nothing otherwise.
 */
import type { ContentPart } from '@jobstead/shared';

export const ACCEPT = '.pdf,.docx,.txt,.md,.markdown,.png,.jpg,.jpeg,.webp';
export const ACCEPT_LABEL = 'PDF, DOCX, TXT, MD, PNG, JPG or WEBP';

const MAX_IMAGE = 5 * 1024 * 1024;
const MAX_DOC = 15 * 1024 * 1024;
/** Longest text an attachment may hold. Longer files are refused (see tooLongMessage). */
export const MAX_TEXT_CHARS = 120_000;
/** Files per message. */
export const MAX_FILES = 5;
/** Combined size of one message's attachments as sent (base64 images count at their encoded size). The proxy refuses requests over 12 MB. */
const MAX_TOTAL_CHARS = 8 * 1024 * 1024;

export interface Attachment {
  name: string;
  parts: ContentPart[];
}

export class AttachmentError extends Error {}

/** Characters an attachment adds to the request. */
const sizeOf = (a: Attachment) => a.parts.reduce((n, p) => n + (p.type === 'text' ? p.text.length : p.image_url.url.length), 0);

/** True when adding `next` keeps the message's attachments within the combined size limit. */
export const fitsWith = (current: Attachment[], next: Attachment) =>
  current.reduce((n, a) => n + sizeOf(a), sizeOf(next)) <= MAX_TOTAL_CHARS;

const ext = (name: string) => name.toLowerCase().split('.').pop() ?? '';

export function isAccepted(file: File) {
  return ['pdf', 'docx', 'txt', 'md', 'markdown', 'png', 'jpg', 'jpeg', 'webp'].includes(ext(file.name));
}

const asText = (name: string, text: string): ContentPart => ({ type: 'text', text: `Attached file "${name}":\n\n${text}` });

/** "186k": rounded up, so a file just over the limit never reads as equal to it. */
const kChars = (n: number) => `${Math.ceil(n / 1000)}k`;

/**
 * A file over the limit is refused, never cut short: a partial file (above
 * all a partial Jobstead file) is worse than none. A file this large has
 * outgrown the demo, so the message also points to the user's own AI chat.
 */
export const tooLongMessage = (name: string, chars: number) =>
  `${name} is too long to send (${kChars(chars)} characters, limit ${kChars(MAX_TEXT_CHARS)}). ` +
  'Paste the part you need instead, or continue in your personal AI chat (ChatGPT, Claude, Gemini or similar): ' +
  'paste your Jobstead file as the first message to carry on.';

function dataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

async function pdfText(file: File): Promise<string> {
  const pdfjs = await import('pdfjs-dist');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).toString();
  const doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
  const pages: string[] = [];
  for (let i = 1; i <= Math.min(doc.numPages, 40); i++) {
    const content = await (await doc.getPage(i)).getTextContent();
    pages.push(content.items.map((it) => ('str' in it ? it.str + (it.hasEOL ? '\n' : ' ') : '')).join(''));
  }
  return pages.join('\n\n');
}

async function docxText(file: File): Promise<string> {
  const mammoth = (await import('mammoth/mammoth.browser.js')).default as {
    extractRawText(o: { arrayBuffer: ArrayBuffer }): Promise<{ value: string }>;
  };
  return (await mammoth.extractRawText({ arrayBuffer: await file.arrayBuffer() })).value;
}

export async function readAttachment(file: File): Promise<Attachment> {
  const e = ext(file.name);
  if (!isAccepted(file)) throw new AttachmentError('type');
  if (['png', 'jpg', 'jpeg', 'webp'].includes(e)) {
    if (file.size > MAX_IMAGE) throw new AttachmentError('Images must be under 5 MB.');
    const url = await dataUrl(file);
    if (!/^data:image\/(png|jpeg|webp);base64,/.test(url)) throw new AttachmentError('type');
    return { name: file.name, parts: [{ type: 'image_url', image_url: { url } }] };
  }
  if (file.size > MAX_DOC) throw new AttachmentError('Documents must be under 15 MB.');
  let text: string;
  try {
    if (e === 'pdf') text = await pdfText(file);
    else if (e === 'docx') text = await docxText(file);
    else text = await file.text();
  } catch {
    throw new AttachmentError(`${file.name} couldn't be read. Try another file or paste the text.`);
  }
  text = text.trim();
  if (!text) throw new AttachmentError(`No text found in ${file.name}. Try pasting the text instead.`);
  if (text.length > MAX_TEXT_CHARS) throw new AttachmentError(tooLongMessage(file.name, text.length));
  return { name: file.name, parts: [asText(file.name, text)] };
}
