import { describe, expect, test } from 'bun:test';
import { acceptanceItems } from './acceptance-criteria.ts';

const count = (body: string): number => acceptanceItems(body).length;

// The shape consumer issues use: plain bullets under an Acceptance criteria heading, no checkboxes.
const AC_SECTION = [
  '## Problem',
  '- context bullet, not a criterion',
  '',
  '## Acceptance criteria',
  '',
  '- PR #9033 reports `mergeable=MERGEABLE`',
  '- Narrow local checks pass and the rebased head is pushed once.',
  '',
  'Pareto: gain=7 effort=2 priority=63',
].join('\n');

describe('acceptanceItems — checkbox lines', () => {
  test('every checkbox line counts, at any indent, and plain brackets do not', () => {
    expect(count('- [ ] a\n- [x] b\n* [ ] c\n  - [X] d\nplain [ ] text')).toBe(4);
  });

  test('fences follow CommonMark and never hide a checkbox line', () => {
    expect(count('```\nfoo\n- [ ] a\n- [ ] b')).toBe(2);
    expect(count('```\n~~~\n```\n## Acceptance criteria\n- a')).toBe(1);
    expect(count('````\n```\n## Acceptance criteria\n- a\n````\n## Acceptance criteria\n- b')).toBe(1);
    expect(count('## Acceptance criteria\n```\n- not a criterion\n```\n- a')).toBe(1);
  });
});

describe('acceptanceItems — section heading', () => {
  test('Acceptance criteria, Acceptance and AC headings open a section, in any case', () => {
    expect(count(AC_SECTION)).toBe(2);
    expect(count('### ACCEPTANCE CRITERIA\n1. one\n2) two\n* three')).toBe(3);
    expect(count('## Acceptance criteria (draft)\n- a')).toBe(1);
    expect(count('## Acceptance\n- a\n- b')).toBe(2);
    expect(count('## AC\n- a')).toBe(1);
    expect(count('## Acceptance tests\n- a')).toBe(1);
    expect(count('## AC-1 login\n- a')).toBe(1);
  });

  test('other headings, a bold pseudo-heading and a fenced heading open no section', () => {
    expect(count('## Problem\n- a\n- b')).toBe(0);
    expect(count('## Accessibility\n- a')).toBe(0);
    expect(count('## Actions\n- a')).toBe(0);
    expect(count('**Acceptance criteria**\n- a')).toBe(0);
    expect(count('```\n## Acceptance criteria\n- a\n```')).toBe(0);
  });
});

describe('acceptanceItems — section items', () => {
  test('the section ends at a heading of the same or higher level, not a deeper one', () => {
    expect(count('## Acceptance criteria\n- a\n### Edge cases\n- b\n## Notes\n- c\n# Other\n- d')).toBe(2);
  });

  test('a checkbox inside the section counts once and nested plain sub-bullets do not count', () => {
    expect(count('## Acceptance criteria\n- [ ] a\n- b\n  - detail of b\n\t- tab detail\n    1. deeper')).toBe(2);
  });

  test('an Acceptance criteria heading nested under another counts each item once', () => {
    expect(count('## Acceptance criteria\n- a\n### Acceptance criteria (draft)\n- b\n- c')).toBe(3);
    expect(count('### Acceptance criteria\n- a\n#### acceptance criteria detail\n- b\n- c')).toBe(3);
    expect(count('## Acceptance criteria\n- [ ] a\n### Acceptance criteria\n- [ ] b\n- c')).toBe(3);
  });
});

describe('acceptanceItems — item text', () => {
  test('returns the text after the marker, in body order', () => {
    expect(acceptanceItems('- [ ] first box\n## AC\n- plain one\n2) numbered\n- [x] done box')).toEqual([
      'first box',
      'plain one',
      'numbered',
      'done box',
    ]);
  });

  test('an empty checkbox is an item with empty text', () => {
    expect(acceptanceItems('- [ ]\n- [x] done')).toEqual(['', 'done']);
  });

  test('a CRLF body reads like its LF form', () => {
    expect(acceptanceItems(AC_SECTION.replaceAll('\n', '\r\n'))).toEqual(acceptanceItems(AC_SECTION));
    expect(acceptanceItems('- [ ] a\r\n- [ ] b\r\n')).toEqual(['a', 'b']);
  });
});
