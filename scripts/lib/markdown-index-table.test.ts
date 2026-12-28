import { describe, expect, test } from 'bun:test';
import * as checkCommon from './check-common.ts';
import * as markdownIndexTable from './markdown-index-table.ts';
import {
  IndexFragmentShapeError,
  UnclassifiableAdrFragmentError,
  appendAdrIndexRowIfAbsent,
  appendIndexRowIfAbsent,
  assertIndexFragmentShape,
  assertNoEmbeddedNewline,
  byPathByteOrder,
  escapeTableCell,
  findPipeTableViolations,
  findTableBlock,
  isAdrIndexHeader,
  lookupIndexStatus,
  parseDecisionsIndexStatusMap,
  parseIndexTableRows,
  readIndexColumns,
  renderIndexRowLine,
  splitUnescapedPipes,
  unescapeTableCell,
  type RootIndexRow,
} from './markdown-index-table.ts';

describe('markdown-index-table direct unit coverage', () => {
  test('parseIndexTableRows parses 5-column rows and round-trips escaped pipes from renderIndexRowLine', () => {
    const row: RootIndexRow = {
      path: 'reference/pipes.md',
      summary: 'Covers a | b and trailing \\| syntax',
      type: 'reference',
      status: 'current',
      reviewTrigger: 'on change',
    };
    const table = [
      '# Index',
      '',
      '| path | summary | type | status | review_trigger |',
      '|------|---------|------|--------|----------------|',
      renderIndexRowLine(row),
      '',
    ].join('\n');

    expect(parseIndexTableRows(table)).toEqual([row]);
  });

  test('escapeTableCell, splitUnescapedPipes, and unescapeTableCell round-trip pipes and preceding backslashes', () => {
    const values = ['plain', 'left | right', 'slash\\|pipe', 'double\\\\|pipe'];
    for (const value of values) {
      const escaped = escapeTableCell(value);
      const cells = splitUnescapedPipes(`| ${escaped} | other |`);
      expect(cells).toHaveLength(4);
      expect(unescapeTableCell(cells[1].trim())).toBe(value);
    }
  });

  test('assertNoEmbeddedNewline rejects LF and CR while accepting clean single-line values', () => {
    expect(() => assertNoEmbeddedNewline('clean value', 'row-1', 'summary')).not.toThrow();
    expect(() => assertNoEmbeddedNewline('line1\nline2', 'row-1', 'summary')).toThrow(/embedded newline/);
    expect(() => assertNoEmbeddedNewline('line1\rline2', 'row-1', 'summary')).toThrow(/embedded newline/);
  });

  test('byPathByteOrder sorts deterministically by UTF-16 code-unit order', () => {
    const rows = [{ path: 'b.md' }, { path: 'A.md' }, { path: 'a.md' }];
    expect([...rows].sort(byPathByteOrder).map((r) => r.path)).toEqual(['A.md', 'a.md', 'b.md']);
  });

  test('findTableBlock finds separator and contiguous pipe block or returns -1 when absent', () => {
    const lines = ['# Title', '| path | status |', '|------|--------|', '| a.md | current |', '', 'Trailing note'];
    expect(findTableBlock(lines)).toEqual({ separatorIdx: 2, blockEnd: 4 });
    expect(findTableBlock(['# No table here', 'Just prose'])).toEqual({ separatorIdx: -1, blockEnd: -1 });
  });

  test('appendIndexRowIfAbsent inserts sorted by path and deduplicates link-wrapped vs bare paths', () => {
    const initial = [
      '| path | summary | type | status | review_trigger |',
      '|------|---------|------|--------|----------------|',
      '| [reference/z.md](reference/z.md) | Z doc | reference | current | on change |',
      '',
    ].join('\n');

    const dup = appendIndexRowIfAbsent(initial, {
      path: 'reference/z.md',
      summary: 'Duplicate',
      type: 'reference',
      status: 'current',
      reviewTrigger: 'never',
    });
    expect(dup).toEqual({ content: initial, appended: false });

    const added = appendIndexRowIfAbsent(initial, {
      path: 'audits/a.md',
      summary: 'A audit',
      type: 'audit',
      status: 'current',
      reviewTrigger: 'on release',
    });
    expect(added.appended).toBe(true);
    expect(parseIndexTableRows(added.content).map((r) => r.path)).toEqual(['audits/a.md', '[reference/z.md](reference/z.md)']);
  });

  test('isAdrIndexHeader and assertIndexFragmentShape distinguish schemas and reject misaligned fragments', () => {
    const blackholeIndex = '| path | summary | type | status | review_trigger |\n|------|---------|------|--------|----------------|\n';
    const adrIndex = '| ADR | Title | Status | Date |\n|-----|-------|--------|------|\n';

    expect(isAdrIndexHeader(blackholeIndex)).toBe(false);
    expect(isAdrIndexHeader(adrIndex)).toBe(true);
    expect(() =>
      assertIndexFragmentShape(blackholeIndex, '| ADR-001-x.md | Title | adr | accepted | on change |'),
    ).not.toThrow();
    expect(() =>
      assertIndexFragmentShape(blackholeIndex, '| ADR-001 | Title | Accepted | 2026-01-01 |'),
    ).toThrow(IndexFragmentShapeError);
    expect(() =>
      assertIndexFragmentShape(blackholeIndex, '| ADR-001-x.md | adr | Title | accepted | on change |'),
    ).toThrow(IndexFragmentShapeError);
  });

  test('readIndexColumns, parseDecisionsIndexStatusMap, and lookupIndexStatus handle both schemas', () => {
    const adrIndex = [
      '| ADR | Title | Status | Date |',
      '|-----|-------|--------|------|',
      '| [ADR-001](./ADR-001-alpha.md) | Alpha | **Accepted** | 2026-01-01 |',
      '| ADR-002 | Beta | _Superseded by ADR-003_ | 2026-01-02 |',
    ].join('\n');

    expect(readIndexColumns(adrIndex, 'ADR', 'Title')).toEqual([
      { key: '[ADR-001](./ADR-001-alpha.md)', value: 'Alpha' },
      { key: 'ADR-002', value: 'Beta' },
    ]);

    const statusMap = parseDecisionsIndexStatusMap(adrIndex);
    expect(statusMap.get('ADR-001-alpha.md')).toBe('accepted');
    expect(statusMap.get('ADR-002')).toBe('superseded');
    expect(lookupIndexStatus(statusMap, 'ADR-002-beta.md', ['ADR-001-alpha.md', 'ADR-002-beta.md'])).toBe('superseded');
    expect(
      lookupIndexStatus(statusMap, 'ADR-002-beta.md', ['ADR-002-beta.md', 'ADR-002-collision.md']),
    ).toBeUndefined();
  });

  test('parseDecisionsIndexStatusMap unwraps markdown links, path prefixes, and filenames with ) in both schemas', () => {
    const pathIndex = [
      '| path | summary | type | status | review_trigger |',
      '|------|---------|------|--------|----------------|',
      '| [ADR-001-auth.md](ADR-001-auth.md) | Auth | adr | accepted | on change |',
      '| [ADR-002-sync.md](./ADR-002-sync.md) | Sync | adr | superseded | on change |',
      '| [ADR-003-cache.md](decisions/ADR-003-cache.md) | Cache | adr | deprecated | on change |',
      '| ./ADR-004-bare.md | Bare relative | adr | accepted | on change |',
      '| [ADR-005-auth(v2).md](./ADR-005-auth(v2).md) | Auth v2 | adr | Accepted | on change |',
      '| [README.md](./README.md) | Overview | index | current | on change |',
    ].join('\n');

    const pathStatusMap = parseDecisionsIndexStatusMap(pathIndex);
    expect(pathStatusMap).toEqual(
      new Map([
        ['ADR-001-auth.md', 'accepted'],
        ['ADR-002-sync.md', 'superseded'],
        ['ADR-003-cache.md', 'deprecated'],
        ['ADR-004-bare.md', 'accepted'],
        ['ADR-005-auth(v2).md', 'Accepted'],
      ]),
    );

    const adrIndexWithParens = [
      '| ADR | Title | Status | Date |',
      '|-----|-------|--------|------|',
      '| [ADR-001](./ADR-001-auth(v2).md) | Auth v2 | Accepted | 2026-01-01 |',
      '| [ADR-002](decisions/ADR-002-sync(beta).md) | Sync beta | **Superseded by ADR-003** | 2026-01-02 |',
    ].join('\n');

    const adrStatusMap = parseDecisionsIndexStatusMap(adrIndexWithParens);
    expect(adrStatusMap).toEqual(
      new Map([
        ['ADR-001-auth(v2).md', 'accepted'],
        ['ADR-002-sync(beta).md', 'superseded'],
      ]),
    );
  });

  test('appendAdrIndexRowIfAbsent renders, sorts, deduplicates, and rejects unclassifiable fragments', () => {
    const adrIndex = [
      '| ADR | Title | Status | Date |',
      '|-----|-------|--------|------|',
      '| [ADR-010](./ADR-010-ten.md) | Ten | Accepted | 2026-01-10 |',
    ].join('\n');

    const inserted = appendAdrIndexRowIfAbsent(
      adrIndex,
      '| ADR-002-two.md | Two | adr | accepted | on change |',
      { today: '2026-02-01' },
    );
    expect(inserted.appended).toBe(true);
    expect(readIndexColumns(inserted.content, 'adr', 'date')).toEqual([
      { key: '[ADR-002](./ADR-002-two.md)', value: '2026-02-01' },
      { key: '[ADR-010](./ADR-010-ten.md)', value: '2026-01-10' },
    ]);

    const dup = appendAdrIndexRowIfAbsent(
      inserted.content,
      '| ADR-002 | Two | Accepted | 2026-02-01 |',
      { today: '2026-02-01' },
    );
    expect(dup).toEqual({ content: inserted.content, appended: false });

    expect(() =>
      appendAdrIndexRowIfAbsent(adrIndex, '| not-an-adr | Title | adr | accepted | trigger |', { today: '2026-02-01' }),
    ).toThrow(UnclassifiableAdrFragmentError);
  });

  test('findPipeTableViolations ignores trailing prose and flags orphaned pipe rows after blockEnd', () => {
    const clean = [
      '| path | status |',
      '|------|--------|',
      '| a.md | current |',
      '',
      '**Note**: legend prose is allowed after the table.',
    ].join('\n');
    expect(findPipeTableViolations(clean)).toEqual([]);

    const broken = [
      '| path | status |',
      '|------|--------|',
      '| a.md | current',
      'orphaned continuation |',
      '| b.md | current |',
    ].join('\n');
    const violations = findPipeTableViolations(broken);
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain('line 5:');
  });
});

describe('check-common.ts re-export identity', () => {
  test('re-exports every value symbol from markdown-index-table.ts with identical references', () => {
    const exportedKeys = Object.keys(markdownIndexTable) as (keyof typeof markdownIndexTable)[];
    expect(exportedKeys.length).toBeGreaterThanOrEqual(18);
    for (const key of exportedKeys) {
      expect(checkCommon[key]).toBe(markdownIndexTable[key]);
    }
  });
});
