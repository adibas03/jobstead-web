/**
 * One look for both downloads. The Word and PDF renderers read only these
 * numbers, so the two files stay in step. Sizes are in points.
 *
 * Single column, no header or footer, standard fonts: the ATS defaults in
 * Jobstead.md §1.2. Arial (Word) and Helvetica (PDF, built in) have the same
 * letter widths.
 */
export const STYLE = {
  font: { docx: 'Arial', pdf: 'Helvetica' },
  mono: { docx: 'Courier New', pdf: 'Courier' },
  /** A4, in points. */
  page: { width: 595.28, height: 841.89 },
  margin: 51, // 18 mm
  /** pitch: distance between lines, as a multiple of the font size. */
  body: { size: 10.5, pitch: 1.3, after: 6 },
  heading: [
    { size: 20, before: 0, after: 6 }, // h1
    { size: 13, before: 14, after: 6, rule: true }, // h2: line under it
    { size: 11.5, before: 10, after: 4 }, // h3
    { size: 10.5, before: 8, after: 3 }, // h4 to h6
  ],
  list: { indent: 14, after: 2 },
  quote: { indent: 12 },
  code: { size: 9.5 },
  table: { cellPad: 4 },
  rule: { width: 0.75 },
  color: { text: '111111', muted: '555555', rule: '999999' },
} as const;

export const headingStyle = (level: number) => STYLE.heading[Math.min(level, 4) - 1];

/**
 * Each renderer sets line spacing as a multiple of its font's own natural
 * line height, and the two differ: pdfmake's Helvetica is 0.925 × the size
 * (ascender − descender), Word's Arial 1.149 × (ascent + descent + gap).
 * Converting from one pitch keeps the lines in the same place in both files.
 */
export const PITCH = {
  pdf: STYLE.body.pitch / 0.925,
  /** Word "auto" line spacing, in 240ths of a line. */
  docx: Math.round((240 * STYLE.body.pitch) / 1.149),
};

/**
 * The space after a block. Blocks only ever get space after, never before:
 * apps disagree on whether "space after" and the next paragraph's "space
 * before" add up (pdfmake) or collapse (LibreOffice, Word in some modes), so
 * using one side only puts every line in the same place in both files.
 *
 * `end` is the gap the enclosing block wants after its last child.
 */
export function gapAfter(cur: { t: string; level?: number }, next: { t: string; level?: number } | undefined, inList: boolean, end: number) {
  const before = next?.t === 'heading' ? headingStyle(next.level ?? 1).before : 0;
  if (cur.t === 'heading') return Math.max(headingStyle(cur.level ?? 1).after, before);
  if (!next) return end;
  if (before) return before;
  return inList ? STYLE.list.after : STYLE.body.after;
}
