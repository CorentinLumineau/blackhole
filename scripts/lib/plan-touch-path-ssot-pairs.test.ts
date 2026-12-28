import { describe, expect, test } from 'bun:test';
import {
  declaredTouchPaths,
  extractBacktickPaths,
  findTouchPathSsotGaps,
  TOUCH_PATH_SSOT_PAIRS,
} from './plan-touch-path-ssot-pairs.ts';

describe('extractBacktickPaths', () => {
  test('extracts every backtick-quoted path from a bullet list', () => {
    const section = '## Critical Files\n- `src/lib/db.ts` — auth client\n- `src/config/auth.ts`\n';
    expect(extractBacktickPaths(section)).toEqual(['src/lib/db.ts', 'src/config/auth.ts']);
  });

  test('section with no backtick paths returns []', () => {
    expect(extractBacktickPaths('## Critical Files\n...\n')).toEqual([]);
  });

  // Reviewer-reproduced false positive on PR #515: a Critical Files bullet citing a V-code and
  // a multi-word command in backticks alongside the real path — only the path is path-shaped.
  test('a mixed-content bullet (path + V-code + command) extracts only the path', () => {
    const section =
      '## Critical Files\n- `src/lib/db.ts` — auth client; requires `V-SEC-03` review and `npm audit`\n';
    expect(extractBacktickPaths(section)).toEqual(['src/lib/db.ts']);
  });
});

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
    ['semicolon-chained exclusions drop every excluded clause', '- No change to `src/b.ts`; do not edit `src/c.ts`.\n- `src/a.ts`'],
    ['a semicolon-chained exclusion with a colon drops its paths', '- No change to `src/b.ts`; out of scope: `src/c.ts`, `src/d.ts`.\n- `src/a.ts`'],
    ['an included clause between semicolon exclusions stays declared', '- No change to `src/b.ts`; add `src/a.ts`; do not touch `src/c.ts`.'],
    ['a semicolon-chained list exclusion drops its nested items', '- No change to `src/b.ts`; out of scope:\n  - `src/c.ts`\n- `src/a.ts`'],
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
  const VCODE_606_TOUCH_PATHS = [
    '## Touch-Paths',
    '- `src/references/blackhole-vcodes.md`',
    '- `src/agents/reviewer.md`',
  ].join('\n');
  const VCODE_606_BODY = [
    '## Task Steps',
    '1. Mint two new V-code rows in blackhole-vcodes.md and update reviewer citations.',
  ].join('\n');

  test('#606 shape: vcode row-mint without facts.ts companion is flagged', () => {
    const gaps = findTouchPathSsotGaps(VCODE_606_TOUCH_PATHS, VCODE_606_BODY);
    expect(gaps.length).toBeGreaterThanOrEqual(1);
    expect(gaps.some((g) => g.missingPath === 'scripts/lib/build/facts.ts')).toBe(true);
    expect(gaps.find((g) => g.missingPath === 'scripts/lib/build/facts.ts')?.reason).toMatch(
      /VCODE_TABLE_ROW_COUNT/,
    );
    expect(gaps.find((g) => g.missingPath === 'scripts/lib/build/facts.ts')?.reason).toMatch(
      /V-GROUND-01/,
    );
  });

  test('companion already declared returns []', () => {
    const touchPaths = [
      '## Touch-Paths',
      '- `src/references/blackhole-vcodes.md`',
      '- `src/agents/reviewer.md`',
      '- `scripts/lib/build/facts.ts`',
    ].join('\n');
    expect(findTouchPathSsotGaps(touchPaths, VCODE_606_BODY)).toEqual([]);
  });

  test('wording-only vcodes edit (no row-add language) returns []', () => {
    const touchPaths = '## Touch-Paths\n- `src/references/blackhole-vcodes.md`\n';
    const body = '## Task Steps\n1. Update V-TEST-01 severity wording in blackhole-vcodes.md only.\n';
    expect(findTouchPathSsotGaps(touchPaths, body)).toEqual([]);
  });

  test('TOUCH_PATH_SSOT_PAIRS documents exactly one relationship', () => {
    expect(TOUCH_PATH_SSOT_PAIRS).toHaveLength(1);
    expect(TOUCH_PATH_SSOT_PAIRS[0].constant).toBe('VCODE_TABLE_ROW_COUNT');
  });

  test('an excluded companion is still a gap when the plan adds a V-code row', () => {
    const section = '- `src/references/blackhole-vcodes.md` (new row)\n\nNot touched: `scripts/lib/build/facts.ts`';
    expect(findTouchPathSsotGaps(section, 'mint a new row').map((g) => g.missingPath)).toEqual(['scripts/lib/build/facts.ts']);
  });

  test('a companion in a semicolon-chained exclusion is still a gap when the plan adds a V-code row', () => {
    const section =
      '- `src/references/blackhole-vcodes.md` (new row)\n- No change to `src/other.ts`; do not edit `scripts/lib/build/facts.ts`.';
    expect(findTouchPathSsotGaps(section, 'mint a new row').map((g) => g.missingPath)).toEqual([
      'scripts/lib/build/facts.ts',
    ]);
  });
});
