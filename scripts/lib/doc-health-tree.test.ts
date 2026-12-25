import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { findAdrsMissingIndexRow } from './adr-index-presence.ts';
import { BUNDLED_DOC_CONTRACT } from './doc-contract.ts';
import { evaluateIndexDangling, evaluateOrphanFiles, evaluateStaleIndexContent } from './doc-health-index.ts';
import {
  collectVocabularyDetails,
  evaluateDocTreeHealth,
  findOversizedDocs,
  findStaleDeprecatedDocs,
  isRootIndexRowCeilingExceeded,
  isTreeSizeAdvisoryExceeded,
  rootIndexRowCeilingDetail,
} from './doc-health-tree.ts';
import { withTempDir } from './test-fixtures.ts';

const write = (dir: string, relPath: string, content: string): void => {
  const abs = path.join(dir, relPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
};

const FM = (fields: Record<string, string>): string =>
  `---\n${Object.entries(fields)
    .map(([k, v]) => `${k}: ${v}`)
    .join('\n')}\n---\n\n# Fixture\n`;

// ---------------------------------------------------------------------------
// V-DOCHEALTH-03 — threshold primitives
// ---------------------------------------------------------------------------
describe('findOversizedDocs (single-doc line ceiling)', () => {
  test('flags a doc over the ceiling, spares one under it', () => {
    const files = [
      { relPath: 'audits/big.md', lineCount: 401 },
      { relPath: 'audits/small.md', lineCount: 399 },
    ];
    expect(findOversizedDocs(files, 400)).toEqual(['audits/big.md']);
  });

  test('excludes INDEX.md from the ceiling (it has its own row ceiling instead)', () => {
    const files = [{ relPath: 'INDEX.md', lineCount: 5000 }];
    expect(findOversizedDocs(files, 400)).toEqual([]);
  });
});

describe('isRootIndexRowCeilingExceeded (root-INDEX row ceiling)', () => {
  test('over the ceiling', () => expect(isRootIndexRowCeilingExceeded(201, 200)).toBe(true));
  test('under the ceiling', () => expect(isRootIndexRowCeilingExceeded(199, 200)).toBe(false));
});

describe('isTreeSizeAdvisoryExceeded (tree-size advisory)', () => {
  test('over the advisory', () => expect(isTreeSizeAdvisoryExceeded(501, 500)).toBe(true));
  test('under the advisory', () => expect(isTreeSizeAdvisoryExceeded(499, 500)).toBe(false));
});

describe('findStaleDeprecatedDocs (deprecation window)', () => {
  const now = new Date('2026-08-07T00:00:00Z');

  test('a deprecated doc past the window is flagged', () => {
    const files = [{ relPath: 'brainstorms/old.md', status: 'deprecated', lastUpdated: '2026-01-01' }];
    expect(findStaleDeprecatedDocs(files, 90, now)).toEqual(['brainstorms/old.md']);
  });

  test('a deprecated doc within the window passes', () => {
    const files = [{ relPath: 'brainstorms/recent.md', status: 'deprecated', lastUpdated: '2026-08-01' }];
    expect(findStaleDeprecatedDocs(files, 90, now)).toEqual([]);
  });

  test('a non-deprecated doc is never flagged regardless of age', () => {
    const files = [{ relPath: 'reference/old.md', status: 'current', lastUpdated: '2020-01-01' }];
    expect(findStaleDeprecatedDocs(files, 90, now)).toEqual([]);
  });

  test('skips decisions/** ADRs even when deprecated and past the window', () => {
    const files = [{ relPath: 'decisions/ADR-003-x.md', status: 'deprecated', lastUpdated: '2020-01-01' }];
    expect(findStaleDeprecatedDocs(files, 90, now)).toEqual([]);
  });

  test('skips INDEX.md even when deprecated and past the window', () => {
    const files = [{ relPath: 'INDEX.md', status: 'deprecated', lastUpdated: '2020-01-01' }];
    expect(findStaleDeprecatedDocs(files, 90, now)).toEqual([]);
  });

  test('skips archived paths (_archive/**) even when deprecated and past the window', () => {
    const files = [{ relPath: '_archive/a.md', status: 'deprecated', lastUpdated: '2020-01-01' }];
    expect(findStaleDeprecatedDocs(files, 90, now)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Extracted helpers: rootIndexRowCeilingDetail & collectVocabularyDetails
// ---------------------------------------------------------------------------
describe('rootIndexRowCeilingDetail (foreign-index guard)', () => {
  const ceiling = BUNDLED_DOC_CONTRACT.thresholds.root_index_rows;
  const rows = (n: number): string => Array.from({ length: n }, (_, i) => `| a/doc-${i}.md | s | audit | current | on release |`).join('\n');

  test('returns null when INDEX.md is absent or within ceiling', () => {
    withTempDir('doc-health-tree', (dir) => {
      expect(rootIndexRowCeilingDetail(dir, ceiling)).toBeNull();
      write(dir, 'INDEX.md', `# Index\n\n| path | summary | type | status | review_trigger |\n|------|---------|------|--------|----------------|\n${rows(2)}\n`);
      expect(rootIndexRowCeilingDetail(dir, ceiling)).toBeNull();
    });
  });

  test('a blackhole-shaped index over the ceiling reports the row count', () => {
    withTempDir('doc-health-tree', (dir) => {
      const n = ceiling + 1;
      write(dir, 'INDEX.md', `# Index\n\n| path | summary | type | status | review_trigger |\n|------|---------|------|--------|----------------|\n${rows(n)}\n`);
      expect(rootIndexRowCeilingDetail(dir, ceiling)).toBe(`INDEX.md row count ${n} exceeds ${ceiling}`);
      expect(evaluateDocTreeHealth(dir).detail).toContain(`INDEX.md row count ${n} exceeds ${ceiling}`);
    });
  });

  test('a foreign-header index is not row-counted and the detail says so', () => {
    withTempDir('doc-health-tree', (dir) => {
      write(dir, 'INDEX.md', `# Docs\n\n| doc | owner | kind | state | when |\n|---|---|---|---|---|\n${rows(ceiling + 100)}\n`);
      const detail = evaluateDocTreeHealth(dir).detail ?? '';
      expect(detail).not.toContain('row count');
      expect(detail).toContain('foreign root INDEX, row ceiling not evaluated');
    });
  });
});

describe('collectVocabularyDetails', () => {
  test('skips INDEX.md and archived docs while reporting malformed trigger, status, ADR status, and type', () => {
    const details = collectVocabularyDetails(
      [
        { relPath: 'INDEX.md', fm: { status: 'bogus', type: 'bogus', review_trigger: 'when #1 closes' } },
        { relPath: '_archive/old.md', fm: { status: 'bogus', type: 'bogus', review_trigger: 'when #2 closes' } },
        { relPath: 'plans/bad.md', fm: { status: 'final', type: 'unknown-kind', review_trigger: 'when #3 closes' } },
        { relPath: 'decisions/ADR-001-x.md', fm: { status: 'invalid-adr', type: 'adr' } },
      ],
      BUNDLED_DOC_CONTRACT,
    );
    expect(details).toHaveLength(4);
    expect(details[0]).toContain('plans/bad.md');
    expect(details[1]).toContain('plans/bad.md (final)');
    expect(details[2]).toContain('decisions/ADR-001-x.md (invalid-adr)');
    expect(details[3]).toContain('plans/bad.md (unknown-kind)');
  });
});

// ---------------------------------------------------------------------------
// evaluateDocTreeHealth end-to-end advisory checks
// ---------------------------------------------------------------------------
describe('evaluateDocTreeHealth review_trigger grammar lint (V-DOCHEALTH-03, advisory)', () => {
  const fm = (trigger: string): string =>
    FM({ type: 'plan', status: 'current', review_trigger: trigger, created: '2026-01-01', last_updated: '2026-01-01' });

  test('a malformed issue-keyed trigger is reported but never blocks', () => {
    withTempDir('doc-health-tree', (dir) => {
      write(dir, 'plans/bad.md', fm('"when #5228 closes"'));
      const result = evaluateDocTreeHealth(dir);
      expect(result.id).toBe('V-DOCHEALTH-03');
      expect(result.ok).toBe(true);
      expect(result.detail).toContain('review_trigger not in grammar');
      expect(result.detail).toContain('plans/bad.md');
    });
  });

  test('a well-formed trigger and enum values add no detail', () => {
    withTempDir('doc-health-tree', (dir) => {
      write(dir, 'plans/good.md', fm('"on issue-close #12"'));
      write(dir, 'plans/enum.md', fm('"on file change"'));
      const result = evaluateDocTreeHealth(dir);
      expect(result.ok).toBe(true);
      expect(result.detail).toBeUndefined();
    });
  });
});

describe('findAdrsMissingIndexRow & evaluateDocTreeHealth (V-DOCHEALTH-03, advisory)', () => {
  const adr = FM({ type: 'adr', status: 'accepted' });
  const INDEX_HEAD = '| path | summary | type | status | review_trigger |\n|---|---|---|---|---|\n';

  test('flags an ADR file whose id appears in INDEX.md only in prose', () => {
    withTempDir('doc-health-tree', (dir) => {
      write(dir, 'decisions/ADR-070-x.md', adr);
      write(dir, 'decisions/INDEX.md', `${INDEX_HEAD}\nADR-070 is taken by another record.\n`);
      expect(findAdrsMissingIndexRow(dir)).toEqual(['ADR-070-x.md']);
    });
  });

  test('a table row carrying the id, bare or as a link, counts as present', () => {
    withTempDir('doc-health-tree', (dir) => {
      write(dir, 'decisions/ADR-070-x.md', adr);
      write(dir, 'decisions/ADR-071-y.md', adr);
      write(
        dir,
        'decisions/INDEX.md',
        '| ADR | Title | Status | Date |\n|---|---|---|---|\n| ADR-070 | x | accepted | 2026-01-01 |\n| [ADR-071](./ADR-071-y.md) | y | accepted | 2026-01-01 |\n',
      );
      expect(findAdrsMissingIndexRow(dir)).toEqual([]);
    });
  });

  test('returns [] when decisions/ or its INDEX.md is absent', () => {
    withTempDir('doc-health-tree', (dir) => {
      expect(findAdrsMissingIndexRow(dir)).toEqual([]);
      write(dir, 'decisions/ADR-070-x.md', adr);
      expect(findAdrsMissingIndexRow(dir)).toEqual([]);
    });
  });

  test('evaluateDocTreeHealth reports the gap as advisory detail, never blocking', () => {
    withTempDir('doc-health-tree', (dir) => {
      write(dir, 'decisions/ADR-070-x.md', adr);
      write(dir, 'decisions/INDEX.md', `${INDEX_HEAD}`);
      const result = evaluateDocTreeHealth(dir);
      expect(result.ok).toBe(true);
      expect(result.detail).toContain('ADR files with no decisions/INDEX.md row: ADR-070-x.md');
    });
  });
});

describe('evaluateDocTreeHealth status vocabulary lint (V-DOCHEALTH-03, advisory)', () => {
  const fm = (status: string): string =>
    FM({ type: 'plan', status, review_trigger: '"on release"', created: '2026-01-01', last_updated: '2026-01-01' });

  test('a non-enum status is listed, an ADR with its own enum is not, and the result stays ok', () => {
    withTempDir('doc-health-tree', (dir) => {
      write(dir, 'plans/leak.md', fm('final'));
      write(dir, 'decisions/ADR-001-x.md', fm('accepted'));
      const result = evaluateDocTreeHealth(dir);
      expect(result.id).toBe('V-DOCHEALTH-03');
      expect(result.ok).toBe(true);
      expect(result.detail).toContain('plans/leak.md');
      expect(result.detail).not.toContain('ADR-001');
    });
  });

  test('a plan archived in place with a matching INDEX row raises no V-DOCHEALTH-01/02/04 failure', () => {
    withTempDir('doc-health-tree', (dir) => {
      write(
        dir,
        'plans/done.md',
        FM({ type: 'plan', status: 'archived', outcome: 'implemented', summary: JSON.stringify('A plan'), review_trigger: '"on release"', created: '2026-01-01', last_updated: '2026-01-01' }),
      );
      write(
        dir,
        'INDEX.md',
        '# Documentation Index\n\n| path | summary | type | status | review_trigger |\n|------|---------|------|--------|----------------|\n| plans/done.md | A plan | plan | archived | on release |\n',
      );
      expect(evaluateIndexDangling(dir).ok).toBe(true);
      expect(evaluateOrphanFiles(dir).ok).toBe(true);
      expect(evaluateStaleIndexContent(dir).ok).toBe(true);
      expect(evaluateDocTreeHealth(dir).detail).toBeUndefined();
    });
  });
});
