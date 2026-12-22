import { describe, expect, test } from 'bun:test';
import { declaredTouchPaths, findTouchPathSsotGaps } from './plan-touch-path-ssot-pairs.ts';

describe('declaredTouchPaths', () => {
  test.each([
    ['a paragraph', 'Not touched: `src/b.ts`.'],
    ['a list item', '- Not touched: `src/b.ts`, `src/c/*.md`'],
    ['wrapped lines', 'Not touched: `src/b.ts` (read\nonly), `src/c.ts`'],
    ['a qualified label', 'Not touched (open PRs): `src/b.ts`'],
    ['bold with Explicitly', '**Explicitly out of scope** (do not touch): `src/b.ts`'],
    ['Explicitly NOT', 'Explicitly NOT touched: `src/b.ts`'],
    ['no change to', 'No change to `src/b.ts` / `src/c.ts`: already right.'],
    ['do not edit', 'Do not edit `src/b.ts`.'],
    ['a list under the label', '**Explicitly out of scope** (do not\ntouch):\n\n- `src/b.ts` stays\n  as it is\n- `src/c.ts`'],
    ['CRLF lines', 'Not touched: `src/b.ts`,\r\n`src/c.ts`\r\n'],
    ['a label after a sentence', 'No build input changes. Not touched: `src/b.ts`'],
  ])('drops the paths of an exclusion written as %s', (_, exclusion) => {
    expect(declaredTouchPaths(`- \`src/a.ts\`\n\n${exclusion}\n`)).toEqual(['src/a.ts']);
  });

  test('an exclusion ends at the next list item or blank line', () => {
    expect(declaredTouchPaths('- Not touched: `src/b.ts`\n- `src/a.ts`\n\nOut of scope: `src/c.ts`\n\n- `src/d.ts`')).toEqual(['src/a.ts', 'src/d.ts']);
  });

  test.each([
    ['nested items end with their parent', '- Not touched:\n  - `src/b.ts`\n  - `src/c.ts`\n- `src/a.ts`'],
    ['a listed exclusion ends at the next paragraph', 'Not touched:\n- `src/b.ts`\n\nAlso `src/a.ts`'],
    ['a CRLF blank line ends it', 'Not touched: `src/b.ts`\r\n\r\n`src/a.ts` (new)'],
    ['a label without a colon ends with its sentence', '- No change to the default in `src/b.ts`. `src/a.ts` gets the test.'],
    ['a label without a colon ends at a semicolon', '- No change to `src/b.ts`; add `src/a.ts`.'],
    ['a wrapped line is no label', '- the lexer is\n  not touched here, but `src/a.ts` gets the test'],
  ])('%s', (_, section) => {
    expect(declaredTouchPaths(section)).toEqual(['src/a.ts']);
  });

  test('a path declared elsewhere stays declared when an exclusion names it', () => {
    expect(declaredTouchPaths('- `src/a.ts`\n- Not touched: the parser in `src/a.ts`, `src/b.ts`')).toEqual(['src/a.ts']);
  });

  test('a conditional path stays declared', () => {
    expect(declaredTouchPaths('- `src/a.ts` only if a constant moves; otherwise not touched')).toEqual(['src/a.ts']);
  });
});

describe('findTouchPathSsotGaps', () => {
  test('an excluded companion is still a gap when the plan adds a V-code row', () => {
    const section = '- `src/references/blackhole-vcodes.md` (new row)\n\nNot touched: `scripts/lib/build/facts.ts`';
    expect(findTouchPathSsotGaps(section, 'mint a new row').map((g) => g.missingPath)).toEqual(['scripts/lib/build/facts.ts']);
  });
});
