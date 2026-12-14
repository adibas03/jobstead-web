/**
 * Markdown tree → Word document, with real Word styles (Heading 1–6, numbered
 * and bulleted lists), so the file stays easy to edit and for an ATS to read.
 * Reads the same STYLE as the PDF.
 */
import {
  AlignmentType,
  BorderStyle,
  Document,
  ExternalHyperlink,
  HeadingLevel,
  LineRuleType,
  LevelFormat,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
  type ILevelsOptions,
  type INumberingOptions,
  type IParagraphOptions,
  type ParagraphChild,
} from 'docx';
import { PITCH, STYLE, gapAfter, headingStyle } from './style';
import type { Align, Block, Inline } from './tree';
import type { DocMeta } from './pdf';

/** Points → twentieths of a point (Word's spacing unit). */
const tw = (pt: number) => Math.round(pt * 20);
/** Points → half-points (Word's font-size unit). */
const hp = (pt: number) => Math.round(pt * 2);

const LINE = PITCH.docx;
const HEADINGS = [
  HeadingLevel.HEADING_1,
  HeadingLevel.HEADING_2,
  HeadingLevel.HEADING_3,
  HeadingLevel.HEADING_4,
  HeadingLevel.HEADING_5,
  HeadingLevel.HEADING_6,
];
const BULLETS = ['•', '◦', '▪'];
const MAX_LEVEL = 8;

const ruleBorder = { style: BorderStyle.SINGLE, size: Math.round(STYLE.rule.width * 8), color: STYLE.color.rule, space: 2 };

function runs(inl: Inline, base: { bold?: boolean } = {}): ParagraphChild[] {
  return inl.map((s) => {
    if (s === '\n') return new TextRun({ break: 1 });
    const run = new TextRun({
      text: s.text,
      bold: s.bold || base.bold,
      italics: s.italic,
      strike: s.strike,
      underline: s.link ? {} : undefined,
      font: s.code ? STYLE.mono.docx : undefined,
      size: s.code ? hp(STYLE.code.size) : undefined,
    });
    return s.link ? new ExternalHyperlink({ link: s.link, children: [run] }) : run;
  });
}

const listIndent = (level: number) => tw(STYLE.list.indent * (level + 1));
const HANG = tw(STYLE.list.indent * 0.9);

function levels(format: (typeof LevelFormat)[keyof typeof LevelFormat], start: number): ILevelsOptions[] {
  return Array.from({ length: MAX_LEVEL + 1 }, (_, level) => ({
    level,
    format: format,
    text: format === LevelFormat.BULLET ? BULLETS[level % BULLETS.length] : `%${level + 1}.`,
    start: level === 0 ? start : 1,
    alignment: AlignmentType.LEFT,
    style: { paragraph: { indent: { left: listIndent(level), hanging: HANG } } },
  }));
}

/** Collects the numbering definitions the document needs (one per ordered-list start value). */
class Numbering {
  private configs = new Map<string, INumberingOptions['config'][number]>();
  private next = 1;
  ref(ordered: boolean, start: number) {
    const reference = ordered ? `ol-${start}` : 'ul';
    if (!this.configs.has(reference))
      this.configs.set(reference, { reference, levels: levels(ordered ? LevelFormat.DECIMAL : LevelFormat.BULLET, start) });
    // A fresh instance per list, so numbering restarts.
    return { reference, instance: this.next++ };
  }
  get config() {
    return [...this.configs.values()];
  }
}

type Out = Array<Paragraph | Table>;
interface Ctx {
  level: number;
  indent: number;
  quote: boolean;
}

/** An empty paragraph exactly `pt` high: the space after a table, which can't carry its own. */
const spacer = (pt: number) =>
  new Paragraph({
    children: [new TextRun({ text: '', size: 2 })],
    spacing: { before: 0, after: 0, line: tw(Math.max(pt, 1)), lineRule: LineRuleType.EXACT },
  });

function render(bs: Block[], num: Numbering, ctx: Ctx, end: number): Out {
  const out: Out = [];
  const inList = ctx.level >= 0;
  const para = (opts: IParagraphOptions, after: number) =>
    new Paragraph({
      ...opts,
      spacing: { before: 0, after: tw(after), line: LINE, ...opts.spacing },
      indent: opts.indent ?? (ctx.indent ? { left: ctx.indent } : undefined),
      border: opts.border ?? (ctx.quote ? { left: ruleBorder } : undefined),
    });
  bs.forEach((b, k) => {
    const gap = gapAfter(b, bs[k + 1], inList, end);
    switch (b.t) {
      case 'heading':
        out.push(para({ heading: HEADINGS[Math.min(b.level, 6) - 1], children: runs(b.inline) }, gap));
        break;
      case 'paragraph':
        out.push(para({ children: runs(b.inline) }, gap));
        break;
      case 'list': {
        const level = Math.min(ctx.level + 1, MAX_LEVEL);
        const { reference, instance } = num.ref(b.ordered, b.start);
        b.items.forEach((item, n) => {
          const itemEnd = n < b.items.length - 1 ? STYLE.list.after : gap;
          // The item's first paragraph carries the marker; anything after it
          // (more paragraphs, a nested list) follows at the item's indent.
          const [head, ...rest] = item;
          const textHead = head && (head.t === 'paragraph' || head.t === 'heading');
          const tail = textHead ? rest : item;
          const headGap = textHead ? gapAfter(head, rest[0], true, itemEnd) : STYLE.list.after;
          out.push(
            new Paragraph({
              children: textHead ? runs(head.inline) : [],
              numbering: { reference, level, instance },
              spacing: { before: 0, after: tw(tail.length ? headGap : itemEnd), line: LINE },
            }),
            ...render(tail, num, { level, indent: listIndent(level), quote: ctx.quote }, itemEnd),
          );
        });
        break;
      }
      case 'code': {
        const lines = b.text.split('\n');
        lines.forEach((line, n) =>
          out.push(
            para({ children: [new TextRun({ text: line, font: STYLE.mono.docx, size: hp(STYLE.code.size) })] }, n === lines.length - 1 ? gap : 0),
          ),
        );
        break;
      }
      case 'quote':
        out.push(...render(b.blocks, num, { ...ctx, indent: ctx.indent + tw(STYLE.quote.indent), quote: true }, gap));
        break;
      case 'rule':
        // A 1pt-high paragraph with its bottom border as the line.
        out.push(
          new Paragraph({
            children: [new TextRun({ text: '', size: 2 })],
            border: { bottom: { ...ruleBorder, space: 0 } },
            spacing: { before: 0, after: tw(gap), line: tw(1), lineRule: LineRuleType.EXACT },
          }),
        );
        break;
      case 'table':
        out.push(table(b), spacer(gap));
        break;
    }
  });
  return out;
}

const ALIGN: Record<NonNullable<Align>, (typeof AlignmentType)[keyof typeof AlignmentType]> = {
  left: AlignmentType.LEFT,
  center: AlignmentType.CENTER,
  right: AlignmentType.RIGHT,
};

function table(b: Extract<Block, { t: 'table' }>): Table {
  const cols = Math.max(b.head.length, ...b.rows.map((r) => r.length), 1);
  const pad = tw(STYLE.table.cellPad);
  const row = (cells: Inline[], head: boolean) =>
    new TableRow({
      tableHeader: head,
      children: Array.from(
        { length: cols },
        (_, i) =>
          new TableCell({
            margins: { left: pad, right: pad, top: pad / 2, bottom: pad / 2 },
            children: [
              new Paragraph({
                children: runs(cells[i] ?? [], { bold: head }),
                alignment: b.align[i] ? ALIGN[b.align[i]!] : undefined,
                spacing: { after: 0 },
              }),
            ],
          }),
      ),
    });
  const border = { style: BorderStyle.SINGLE, size: Math.round(STYLE.rule.width * 8), color: STYLE.color.rule };
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    borders: { top: border, bottom: border, left: border, right: border, insideHorizontal: border, insideVertical: border },
    rows: [...(b.head.length ? [row(b.head, true)] : []), ...b.rows.map((r) => row(r, false))],
  });
}

export function docxDocument(tree: Block[], meta: DocMeta): Document {
  const num = new Numbering();
  const children = render(tree, num, { level: -1, indent: 0, quote: false }, 0);
  const heading = (level: number) => {
    const h = headingStyle(level);
    return {
      id: `Heading${level}`,
      name: `Heading ${level}`,
      basedOn: 'Normal',
      next: 'Normal',
      quickFormat: true,
      run: { font: STYLE.font.docx, size: hp(h.size), bold: true, color: STYLE.color.text },
      paragraph: {
        keepNext: true,
        spacing: { before: 0, after: tw(h.after), line: LINE },
        border: 'rule' in h && h.rule ? { bottom: ruleBorder } : undefined,
      },
    };
  };
  return new Document({
    title: meta.title,
    creator: meta.author ?? '',
    lastModifiedBy: meta.author ?? '',
    styles: {
      default: {
        document: {
          run: { font: STYLE.font.docx, size: hp(STYLE.body.size), color: STYLE.color.text },
          paragraph: { spacing: { after: tw(STYLE.body.after), line: LINE } },
        },
      },
      paragraphStyles: [1, 2, 3, 4, 5, 6].map(heading),
    },
    numbering: { config: num.config },
    sections: [
      {
        properties: {
          page: {
            size: { width: tw(STYLE.page.width), height: tw(STYLE.page.height) },
            margin: { top: tw(STYLE.margin), bottom: tw(STYLE.margin), left: tw(STYLE.margin), right: tw(STYLE.margin) },
          },
        },
        children,
      },
    ],
  });
}
