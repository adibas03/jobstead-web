/**
 * The model's Markdown as a plain tree, for the Word and PDF renderers and the
 * Copy text button. It mirrors Markdown's own elements one for one and reads
 * no meaning into them: whatever the model wrote is what gets rendered.
 *
 * Parsed with the same markdown-it instance the chat uses, so a file always
 * matches what the user saw on screen.
 */
import type Token from 'markdown-it/lib/token.mjs';
import { md } from '../markdown';

export interface Span {
  text: string;
  bold?: boolean;
  italic?: boolean;
  strike?: boolean;
  code?: boolean;
  link?: string;
}
/** A run of text: spans, with `'\n'` for a line break. */
export type Inline = Array<Span | '\n'>;

export type Align = 'left' | 'center' | 'right' | undefined;

export type Block =
  | { t: 'heading'; level: number; inline: Inline }
  | { t: 'paragraph'; inline: Inline }
  | { t: 'list'; ordered: boolean; start: number; items: Block[][] }
  | { t: 'code'; text: string }
  | { t: 'quote'; blocks: Block[] }
  | { t: 'rule' }
  | { t: 'table'; align: Align[]; head: Inline[]; rows: Inline[][] };

export function parse(markdown: string): Block[] {
  const tokens = md.parse(markdown, {});
  let i = 0;

  function blocks(close?: string): Block[] {
    const out: Block[] = [];
    while (i < tokens.length) {
      const tok = tokens[i];
      if (close && tok.type === close) {
        i++;
        return out;
      }
      const b = block();
      if (b) out.push(b);
    }
    return out;
  }

  function block(): Block | null {
    const tok = tokens[i++];
    switch (tok.type) {
      case 'heading_open': {
        const b: Block = { t: 'heading', level: Number(tok.tag.slice(1)) || 1, inline: inline(tokens[i]) };
        i += 2;
        return b;
      }
      case 'paragraph_open': {
        const b: Block = { t: 'paragraph', inline: inline(tokens[i]) };
        i += 2;
        return b;
      }
      case 'bullet_list_open':
      case 'ordered_list_open': {
        const ordered = tok.type === 'ordered_list_open';
        const start = Number(tok.attrGet('start') ?? 1) || 1;
        const end = ordered ? 'ordered_list_close' : 'bullet_list_close';
        const items: Block[][] = [];
        while (i < tokens.length && tokens[i].type !== end) {
          if (tokens[i].type === 'list_item_open') {
            i++;
            items.push(blocks('list_item_close'));
          } else i++;
        }
        i++;
        return { t: 'list', ordered, start, items };
      }
      case 'blockquote_open':
        return { t: 'quote', blocks: blocks('blockquote_close') };
      case 'fence':
      case 'code_block':
        return { t: 'code', text: tok.content.replace(/\n$/, '') };
      case 'hr':
        return { t: 'rule' };
      case 'table_open':
        return table();
      default:
        return null;
    }
  }

  function table(): Block {
    const align: Align[] = [];
    const head: Inline[] = [];
    const rows: Inline[][] = [];
    let row: Inline[] | null = null;
    let inHead = false;
    while (i < tokens.length && tokens[i].type !== 'table_close') {
      const tok = tokens[i++];
      if (tok.type === 'thead_open') inHead = true;
      else if (tok.type === 'thead_close') inHead = false;
      else if (tok.type === 'tr_open') row = [];
      else if (tok.type === 'tr_close' && row) {
        if (!inHead) rows.push(row);
        row = null;
      } else if (tok.type === 'th_open' || tok.type === 'td_open') {
        const style = tok.attrGet('style') ?? '';
        const a = /text-align:\s*(left|center|right)/.exec(style)?.[1] as Align;
        const cell = inline(tokens[i]);
        i += 2;
        if (inHead) {
          head.push(cell);
          align.push(a);
        } else row?.push(cell);
      }
    }
    i++;
    return { t: 'table', align, head, rows };
  }

  return blocks();
}

function inline(tok: Token | undefined): Inline {
  const out: Inline = [];
  const state = { bold: 0, italic: 0, strike: 0 };
  const links: string[] = [];
  for (const c of tok?.children ?? []) {
    switch (c.type) {
      case 'text':
        if (c.content) push(c.content);
        break;
      case 'code_inline':
        push(c.content, { code: true });
        break;
      case 'softbreak':
        push(' ');
        break;
      case 'hardbreak':
        out.push('\n');
        break;
      case 'strong_open':
        state.bold++;
        break;
      case 'strong_close':
        state.bold--;
        break;
      case 'em_open':
        state.italic++;
        break;
      case 'em_close':
        state.italic--;
        break;
      case 's_open':
        state.strike++;
        break;
      case 's_close':
        state.strike--;
        break;
      case 'link_open':
        links.push(c.attrGet('href') ?? '');
        break;
      case 'link_close':
        links.pop();
        break;
    }
  }
  return out;

  function push(text: string, extra: Partial<Span> = {}) {
    const s: Span = { text, ...extra };
    if (state.bold) s.bold = true;
    if (state.italic) s.italic = true;
    if (state.strike) s.strike = true;
    const link = links[links.length - 1];
    if (link && /^(https?:|mailto:)/i.test(link)) s.link = link;
    const prev = out[out.length - 1];
    // Merge with the previous span when the formatting is the same.
    if (prev && prev !== '\n' && same(prev, s)) prev.text += text;
    else out.push(s);
  }
}

const same = (a: Span, b: Span) =>
  !!a.bold === !!b.bold && !!a.italic === !!b.italic && !!a.strike === !!b.strike && !!a.code === !!b.code && a.link === b.link;

/** Inline as plain text. */
export const inlineText = (inl: Inline) => inl.map((s) => (s === '\n' ? '\n' : s.text)).join('');

/** The first level-1 heading, if the document has one (used for the file name and author). */
export function title(tree: Block[]): string | undefined {
  const h = tree.find((b) => b.t === 'heading' && b.level === 1);
  return h?.t === 'heading' ? inlineText(h.inline).trim() || undefined : undefined;
}

/** The document as plain text, for pasting into forms and emails. */
export function toPlainText(tree: Block[]): string {
  const out: string[] = [];
  const emit = (bs: Block[], indent: string) => {
    for (const b of bs) {
      // A blank line between top-level blocks.
      if (!indent && out.length && out[out.length - 1] !== '') out.push('');
      switch (b.t) {
        case 'heading':
        case 'paragraph':
          out.push(indent + spanText(b.inline).replace(/\n/g, '\n' + indent));
          break;
        case 'list':
          b.items.forEach((item, n) => {
            const marker = b.ordered ? `${b.start + n}. ` : '• ';
            const pad = ' '.repeat(marker.length);
            const before = out.length;
            emit(item, indent + pad);
            if (out.length > before) out[before] = indent + marker + out[before].slice(indent.length + pad.length);
            else out.push(indent + marker.trimEnd());
          });
          break;
        case 'code':
          out.push(b.text.replace(/^/gm, indent));
          break;
        case 'quote':
          emit(b.blocks, indent + '  ');
          break;
        case 'rule':
          out.push(indent + '—'.repeat(3));
          break;
        case 'table':
          if (b.head.length) out.push(indent + b.head.map(spanText).join(' | '));
          for (const r of b.rows) out.push(indent + r.map(spanText).join(' | '));
          break;
      }
    }
  };
  emit(tree, '');
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

/** Spans as text, keeping a link's address when its text doesn't show it. */
function spanText(inl: Inline): string {
  return inl
    .map((s) => {
      if (s === '\n') return '\n';
      if (!s.link) return s.text;
      const bare = s.link.replace(/^mailto:/i, '').replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, '');
      return s.text.includes(bare) ? s.text : `${s.text} (${s.link.replace(/^mailto:/i, '')})`;
    })
    .join('');
}
