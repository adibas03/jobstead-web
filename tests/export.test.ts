import { describe, expect, it } from 'vitest';
import { unzipSync, strFromU8 } from 'fflate';
import { Packer } from 'docx';
import { parse, toPlainText, type Block, type Inline } from '../web/src/lib/export/tree';
import { docxDocument } from '../web/src/lib/export/docx';
import { pdfDefinition } from '../web/src/lib/export/pdf';
import { docFile } from '../web/src/lib/docs';

const RESUME = `# Ada Example

Lagos, Nigeria | ada@example.com | [github.com/ada](https://github.com/ada)

## Summary

Engineering Manager with **10+ years** shipping *payments* products.

## Experience

**Chief Technology Officer** | Flex Finance | November 2019 - December 2025

- Built the first version of the platform
- Grew the team to 15 engineers
  - Promoted two leads
  - Ran \`incident\` reviews

1. First numbered point
2. Second numbered point

| Skill | Years |
| :--- | ---: |
| TypeScript | 9 |
| Go | 3 |

> A quoted line

---

Old title ~~struck~~ kept.
Line one\\
Line two
`;

/** Every piece of text the reader should see, in order. */
function pieces(tree: Block[]): string[] {
  const out: string[] = [];
  const inl = (i: Inline) => out.push(i.map((s) => (s === '\n' ? '' : s.text)).join(''));
  const walk = (bs: Block[]) => {
    for (const b of bs) {
      if (b.t === 'heading' || b.t === 'paragraph') inl(b.inline);
      else if (b.t === 'list') b.items.forEach(walk);
      else if (b.t === 'quote') walk(b.blocks);
      else if (b.t === 'code') out.push(b.text);
      else if (b.t === 'table') [b.head, ...b.rows].forEach((r) => r.forEach(inl));
    }
  };
  walk(tree);
  return out;
}

const squash = (s: string) => s.replace(/\s+/g, '');
function expectInOrder(haystack: string, needles: string[]) {
  const h = squash(haystack);
  let at = 0;
  for (const n of needles) {
    const i = h.indexOf(squash(n), at);
    expect(i, `missing or out of order: ${n}`).toBeGreaterThanOrEqual(0);
    at = i + squash(n).length;
  }
}

describe('markdown tree', () => {
  const tree = parse(RESUME);
  it('mirrors the markdown elements without interpreting them', () => {
    expect(tree.map((b) => (b.t === 'heading' ? `h${b.level}` : b.t))).toEqual([
      'h1', 'paragraph', 'h2', 'paragraph', 'h2', 'paragraph', 'list', 'list', 'table', 'quote', 'rule', 'paragraph',
    ]);
  });
  it('keeps formatting, links, nesting and line breaks', () => {
    const contact = tree[1] as Extract<Block, { t: 'paragraph' }>;
    expect(contact.inline).toContainEqual({ text: 'github.com/ada', link: 'https://github.com/ada' });
    const summary = tree[3] as Extract<Block, { t: 'paragraph' }>;
    expect(summary.inline).toContainEqual({ text: '10+ years', bold: true });
    expect(summary.inline).toContainEqual({ text: 'payments', italic: true });
    const list = tree[6] as Extract<Block, { t: 'list' }>;
    expect(list.items[1][1]).toMatchObject({ t: 'list', ordered: false });
    const ordered = tree[7] as Extract<Block, { t: 'list' }>;
    expect(ordered).toMatchObject({ ordered: true, start: 1 });
    const table = tree[8] as Extract<Block, { t: 'table' }>;
    expect(table.align).toEqual(['left', 'right']);
    expect(table.rows).toHaveLength(2);
    const last = tree[11] as Extract<Block, { t: 'paragraph' }>;
    expect(last.inline).toContainEqual({ text: 'struck', strike: true });
    expect(last.inline).toContain('\n');
  });
  it('drops links that are not web or mail addresses', () => {
    const [p] = parse('[x](javascript:alert(1))') as Array<Extract<Block, { t: 'paragraph' }>>;
    expect(p.inline).toEqual([{ text: '[x](javascript:alert(1))' }]);
  });
});

describe('plain text copy', () => {
  it('reads cleanly, with no markdown syntax', () => {
    const text = toPlainText(parse(RESUME));
    expect(text).not.toMatch(/\*\*|^#|~~|`/m);
    expect(text).toContain('• Built the first version of the platform');
    expect(text).toContain('\n  • Promoted two leads');
    expect(text).toContain('1. First numbered point\n2. Second numbered point');
    expect(text).toContain('TypeScript | 9');
    expect(text).toContain('Line one\nLine two');
    expect(text.startsWith('Ada Example\n\nLagos')).toBe(true);
  });
  it('keeps a link address the text does not show', () => {
    expect(toPlainText(parse('See [my site](https://ada.dev/work).'))).toBe('See my site (https://ada.dev/work).\n');
    expect(toPlainText(parse('[github.com/ada](https://github.com/ada)'))).toBe('github.com/ada\n');
  });
});

describe('file names', () => {
  it('uses the first heading and the company when there are any', () => {
    expect(docFile(RESUME, 'resume', 'KOR Protocol')).toEqual({
      base: 'Ada-Example-Resume-KOR-Protocol',
      title: 'Ada Example - Resume - KOR Protocol',
      author: 'Ada Example',
    });
    expect(docFile('Dear team,\n\nHello.', 'cover_letter').base).toBe('Cover-letter');
    expect(docFile('# A/B: "C"', 'resume', 'X\\Y').base).toBe('A-B-C-Resume-X-Y');
  });
});

describe('Word and PDF say the same thing', () => {
  const tree = parse(RESUME);
  const meta = { title: 'Ada Example - Resume', author: 'Ada Example' };

  it('Word file holds every piece of text, in order, with real styles', async () => {
    const buf = await Packer.toBuffer(docxDocument(tree, meta));
    const files = unzipSync(new Uint8Array(buf));
    const xml = strFromU8(files['word/document.xml']);
    const text = [...xml.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)].map((m) => m[1].replace(/&amp;/g, '&')).join(' ');
    expectInOrder(text, pieces(tree));
    expect(xml).toContain('w:val="Heading1"');
    expect(xml).toContain('w:val="Heading2"');
    expect(xml).toContain('<w:numPr>');
    expect(xml).not.toMatch(/<w:(hdr|ftr)Reference/);
    const core = strFromU8(files['docProps/core.xml']);
    expect(core).toContain('<dc:title>Ada Example - Resume</dc:title>');
    expect(core).toContain('<dc:creator>Ada Example</dc:creator>');
  });

  it('PDF holds every piece of text, in order, as real text', async () => {
    const pdfmake = (await import('pdfmake')).default as unknown as {
      setFonts(f: unknown): void;
      createPdf(d: unknown): { getBuffer(): Promise<Uint8Array> };
    };
    pdfmake.setFonts({
      Helvetica: { normal: 'Helvetica', bold: 'Helvetica-Bold', italics: 'Helvetica-Oblique', bolditalics: 'Helvetica-BoldOblique' },
      Courier: { normal: 'Courier', bold: 'Courier-Bold', italics: 'Courier-Oblique', bolditalics: 'Courier-BoldOblique' },
    });
    const buf = await pdfmake.createPdf(pdfDefinition(tree, meta)).getBuffer();
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const doc = await pdfjs.getDocument({ data: new Uint8Array(buf), useSystemFonts: false }).promise;
    let text = '';
    for (let p = 1; p <= doc.numPages; p++) {
      const content = await (await doc.getPage(p)).getTextContent();
      text += content.items.map((i) => ('str' in i ? i.str : '')).join(' ') + ' ';
    }
    expectInOrder(text, pieces(tree));
    const { info } = (await doc.getMetadata()) as { info: Record<string, string> };
    expect(info.Title).toBe('Ada Example - Resume');
    expect(info.Author).toBe('Ada Example');
    expect(doc.numPages).toBe(1);
    const page = await doc.getPage(1);
    const [, , w, h] = page.view;
    expect([Math.round(w), Math.round(h)]).toEqual([595, 842]); // A4
  });
});

describe('auto-links', () => {
  it('does not turn abbreviations like B.Sc. into links, but keeps real addresses', async () => {
    const { renderMarkdown } = await import('../web/src/lib/markdown');
    expect(renderMarkdown('B.Sc. and M.Sc')).not.toContain('<a ');
    expect(renderMarkdown('see github.com/ada or https://Example.com')).toMatch(/href="http:\/\/github.com\/ada".*href="https:\/\/Example.com"/);
    expect(renderMarkdown('mail ada@example.com')).toContain('href="mailto:ada@example.com"');
  });
});
