/**
 * Markdown tree → pdfmake document definition. Pure: the browser loader
 * (render.ts) and the tests both feed it to pdfmake. Text stays real text,
 * so ATS parsers can read the PDF.
 */
import type { Content, ContentText, TDocumentDefinitions, TableCell } from 'pdfmake/interfaces';
import { PITCH, STYLE, gapAfter, headingStyle } from './style';
import type { Block, Inline } from './tree';

export interface DocMeta {
  title: string;
  author?: string;
}

const WIDTH = STYLE.page.width - 2 * STYLE.margin;
const hex = (c: string) => `#${c}`;

function runs(inl: Inline, base: Partial<ContentText> = {}): ContentText[] {
  return inl.map((s) => {
    if (s === '\n') return { text: '\n' };
    const r: ContentText = { ...base, text: s.text };
    if (s.bold) r.bold = true;
    if (s.italic) r.italics = true;
    if (s.strike) r.decoration = 'lineThrough';
    if (s.code) {
      r.font = STYLE.mono.pdf;
      r.fontSize = STYLE.code.size;
    }
    if (s.link) {
      r.link = s.link;
      r.decoration = 'underline';
    }
    return r;
  });
}

/** A full-width line; the space above it is the previous block's. */
function rule(after: number): Content {
  return {
    canvas: [{ type: 'line', x1: 0, y1: 0, x2: WIDTH, y2: 0, lineWidth: STYLE.rule.width, lineColor: hex(STYLE.color.rule) }],
    margin: [0, 0, 0, after],
  };
}

function blocks(bs: Block[], inList: boolean, end: number): Content[] {
  const out: Content[] = [];
  bs.forEach((b, k) => {
    const gap = gapAfter(b, bs[k + 1], inList, end);
    switch (b.t) {
      case 'heading': {
        const h = headingStyle(b.level);
        const withRule = 'rule' in h && h.rule;
        out.push({ text: runs(b.inline), fontSize: h.size, bold: true, margin: [0, 0, 0, withRule ? 2 : gap], headlineLevel: b.level });
        if (withRule) out.push(rule(gap));
        break;
      }
      case 'paragraph':
        out.push({ text: runs(b.inline), margin: [0, 0, 0, gap] });
        break;
      case 'list': {
        const items = b.items.map((item, n) => {
          const parts = blocks(item, true, n < b.items.length - 1 ? STYLE.list.after : gap);
          return parts.length === 1 ? parts[0] : { stack: parts };
        });
        const margin: [number, number, number, number] = [STYLE.list.indent / 2, 0, 0, 0];
        out.push(b.ordered ? { ol: items, start: b.start, margin } : { ul: items, margin });
        break;
      }
      case 'code':
        out.push({ text: b.text, font: STYLE.mono.pdf, fontSize: STYLE.code.size, preserveLeadingSpaces: true, margin: [0, 0, 0, gap] });
        break;
      case 'quote':
        out.push({ stack: blocks(b.blocks, inList, gap), color: hex(STYLE.color.muted), margin: [STYLE.quote.indent, 0, 0, 0] });
        break;
      case 'rule':
        out.push(rule(gap));
        break;
      case 'table': {
        const cols = Math.max(b.head.length, ...b.rows.map((r) => r.length), 1);
        const cell = (inl: Inline | undefined, i: number, head: boolean): TableCell => ({
          text: runs(inl ?? [], head ? { bold: true } : {}),
          alignment: b.align[i] ?? 'left',
        });
        const body: TableCell[][] = [];
        if (b.head.length) body.push(Array.from({ length: cols }, (_, i) => cell(b.head[i], i, true)));
        for (const r of b.rows) body.push(Array.from({ length: cols }, (_, i) => cell(r[i], i, false)));
        out.push({
          table: { headerRows: b.head.length ? 1 : 0, widths: Array(cols).fill('*'), body },
          layout: {
            hLineWidth: () => STYLE.rule.width,
            vLineWidth: () => STYLE.rule.width,
            hLineColor: () => hex(STYLE.color.rule),
            vLineColor: () => hex(STYLE.color.rule),
            paddingLeft: () => STYLE.table.cellPad,
            paddingRight: () => STYLE.table.cellPad,
            paddingTop: () => STYLE.table.cellPad / 2,
            paddingBottom: () => STYLE.table.cellPad / 2,
          },
          margin: [0, 0, 0, gap],
        });
        break;
      }
    }
  });
  return out;
}

export function pdfDefinition(tree: Block[], meta: DocMeta): TDocumentDefinitions {
  return {
    pageSize: 'A4',
    pageMargins: STYLE.margin,
    info: { title: meta.title, author: meta.author ?? '', creator: '', producer: '' },
    content: blocks(tree, false, 0),
    defaultStyle: {
      font: STYLE.font.pdf,
      fontSize: STYLE.body.size,
      lineHeight: PITCH.pdf,
      color: hex(STYLE.color.text),
    },
    // Keep a heading with what follows it: move it to the next page when
    // nothing but its own line would follow it on this one.
    pageBreakBefore: (node, q) =>
      !!node.headlineLevel && q.getFollowingNodesOnPage().filter((n) => !(n as { canvas?: unknown }).canvas).length === 0,
  };
}
