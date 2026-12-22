import { fencedLineMask, markdownHeadings, sectionEnd } from './markdown-headings.ts';

const CHECKBOX_LINE = /^[ \t]*[-*][ \t]+\[[ xX]\][ \t]*(.*)$/;
const TOP_LEVEL_ITEM = /^ ?(?:[-*]|\d+[.)])[ \t]+(\S.*)$/;
const AC_HEADING = /^(?:acceptance(?:\s+criteria)?|ac)\b/i;

/**
 * The acceptance criteria of an issue body, as item texts in body order. The one reader behind
 * `ac_count` (forge sync) and the done-verdict coverage check (backlog hygiene).
 *
 * - Every checkbox line is an item, at any indent and inside fenced code too: a checkbox is an
 *   explicit criterion wherever it sits.
 * - A heading whose text starts with `Acceptance criteria`, `Acceptance` or `AC` (any case) opens a
 *   section that runs to the next heading of the same or higher level; a deeper heading stays inside.
 *   A bold line is not a heading, and a heading inside fenced code opens nothing.
 * - In a section, each other list item at the margin (0-1 leading spaces; `-`, `*`, `1.` or `1)`) is
 *   an item. Markdown nests a sub-item two or more spaces in, and a sub-item elaborates one criterion
 *   rather than adding one. Items inside fenced code are examples, not criteria.
 * - A line counts once, even under nested `Acceptance criteria` headings.
 */
export function acceptanceItems(body: string): string[] {
  const lines = body.split('\n').map((line) => line.replace(/\r$/, ''));
  const fenced = fencedLineMask(lines);
  const headings = markdownHeadings(lines);
  const items = new Map<number, string>();
  lines.forEach((line, i) => {
    const box = CHECKBOX_LINE.exec(line);
    if (box) items.set(i, box[1]!.trim());
  });
  for (const heading of headings.filter((h) => AC_HEADING.test(h.text))) {
    for (let i = heading.line + 1; i < sectionEnd(headings, heading, lines.length); i++) {
      const item = fenced[i] || items.has(i) ? null : TOP_LEVEL_ITEM.exec(lines[i]);
      if (item) items.set(i, item[1]!.trim());
    }
  }
  return [...items.keys()].sort((a, b) => a - b).map((i) => items.get(i)!);
}
