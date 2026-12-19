import { describe, expect, it } from 'vitest';
import { AttachmentError, MAX_TEXT_CHARS, readAttachment } from '../web/src/lib/files';

const md = (name: string, chars: number) => new File(['# Jobstead\n' + 'x'.repeat(chars - 11)], name, { type: 'text/markdown' });

describe('text attachments', () => {
  it('sends a file within the limit whole', async () => {
    const a = await readAttachment(md('Jobstead.md', MAX_TEXT_CHARS));
    const part = a.parts[0];
    expect(part.type === 'text' && part.text.endsWith('x'.repeat(50))).toBe(true);
    expect(part.type === 'text' && part.text).not.toContain('truncated');
  });

  it('refuses a longer file instead of cutting it, and points to the own AI chat', async () => {
    const err = await readAttachment(md('Jobstead_Anthony.md', 185_752)).catch((e) => e);
    expect(err).toBeInstanceOf(AttachmentError);
    expect(err.message).toBe(
      'Jobstead_Anthony.md is too long to send (186k characters, limit 120k). Paste the part you need instead, ' +
        'or continue in your personal AI chat (ChatGPT, Claude, Gemini or similar): paste your Jobstead file as the first message to carry on.',
    );
  });

  it('never shows a file just over the limit as the same size as the limit', async () => {
    const err = await readAttachment(md('notes.txt', MAX_TEXT_CHARS + 1)).catch((e) => e);
    expect(err.message).toContain('(121k characters, limit 120k)');
  });
});
