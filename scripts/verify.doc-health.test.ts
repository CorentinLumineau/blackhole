import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import {
  appendIndexRowIfAbsent,
  evaluateIndexDangling,
  evaluateOrphanFiles,
  evaluateFrontmatterPresence,
  evaluateStaleIndexContent,
  findDanglingIndexRows,
  findDateStampedFilenames,
  findMissingFrontmatter,
  findOrphanDocs,
  findOversizedDocs,
  findStaleDeprecatedDocs,
  evaluateDocTreeHealth,
  findStaleIndexRows,
  isRootIndexRowCeilingExceeded,
  isTreeSizeAdvisoryExceeded,
  parseRootIndexRows,
  runChecks,
} from './checks/doc-health.check.ts';
import { root } from './checks/check-utils.ts';
import { findAdrsMissingIndexRow } from './lib/adr-index-presence.ts';
import { BUNDLED_DOC_CONTRACT } from './lib/doc-contract.ts';
import { DOC_HEALTH_THRESHOLDS } from './lib/build/facts.ts';
import { makeTempDir } from './lib/fs.ts';

// Issue #462 (ADR-021 D6 Scope 1) — doc-health.check.ts: doc-tree health thresholds +
// INDEX.md integrity for blackhole's own documentation/ tree. Modeled on
// verify.adr-status.test.ts / verify.parity-matrix.test.ts's synthetic-fixture shape: pure
// helper functions are exercised directly with hand-built inputs; a fixture directory
// (makeTempDir, never the live documentation/ tree) exercises the file-absent SKIP branch.

const withFixtureDir = (fn: (dir: string) => void): void => {
  const dir = makeTempDir('doc-health');
  try {
    fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};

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
// (a) V-DOC-GOV-02 — lifecycle frontmatter presence
// ---------------------------------------------------------------------------
const REQUIRED = ['type', 'status', 'review_trigger', 'created', 'last_updated'];
// Presence entry with every required key present except `missing`.
const presence = (relPath: string, ...missing: string[]) => ({
  relPath,
  present: Object.fromEntries(REQUIRED.map((key) => [key, !missing.includes(key)])),
});

describe('findMissingFrontmatter (V-DOC-GOV-02)', () => {
  test('flags a doc missing any required lifecycle field', () => {
    const files = [presence('foo.md', 'status'), presence('bar.md', 'type'), presence('baz.md', 'review_trigger'), presence('clean.md')];
    expect(findMissingFrontmatter(files)).toEqual([
      { relPath: 'foo.md', keys: ['status'] },
      { relPath: 'bar.md', keys: ['type'] },
      { relPath: 'baz.md', keys: ['review_trigger'] },
    ]);
  });

  test('excludes INDEX.md and milestones/_archived/** even when missing frontmatter', () => {
    const files = [presence('INDEX.md', ...REQUIRED), presence('milestones/_archived/old.md', ...REQUIRED)];
    expect(findMissingFrontmatter(files)).toEqual([]);
  });

  test('excludes _archive/** at any depth even when missing frontmatter', () => {
    const files = [presence('_archive/old.md', ...REQUIRED), presence('reference/_archive/x.md', ...REQUIRED)];
    expect(findMissingFrontmatter(files)).toEqual([]);
  });

  test('does not flag a doc lacking only summary, an optional key (#1403)', () => {
    expect(findMissingFrontmatter([presence('no-summary.md')])).toEqual([]);
  });

  test('a doc missing status still reports exactly status (#1403)', () => {
    expect(findMissingFrontmatter([presence('x.md', 'status')])).toEqual([{ relPath: 'x.md', keys: ['status'] }]);
  });

  test('a consumer-required extra key is reported in the contract key order', () => {
    const files = [{ relPath: 'a.md', present: { type: true, summary: false, status: false } }];
    expect(findMissingFrontmatter(files, ['type', 'summary', 'status'])).toEqual([{ relPath: 'a.md', keys: ['summary', 'status'] }]);
  });

  test('a custom archive rule exempts its own segment only', () => {
    const rule = { segment: '_old', legacy_prefixes: [] };
    const files = [presence('x/_old/a.md', ...REQUIRED), presence('x/_archive/b.md', 'type')];
    expect(findMissingFrontmatter(files, REQUIRED, rule)).toEqual([{ relPath: 'x/_archive/b.md', keys: ['type'] }]);
  });
});

describe('evaluateFrontmatterPresence (V-DOC-GOV-02, advisory)', () => {
  const COMPLETE = {
    type: 'audit',
    summary: JSON.stringify('An audit doc'),
    status: 'current',
    review_trigger: JSON.stringify('on release'),
    created: '2026-01-01',
    last_updated: '2026-01-01',
  };

  test('a doc missing only summary is not reported (#1403)', () => {
    withFixtureDir((dir) => {
      const { summary: _omitted, ...withoutSummary } = COMPLETE;
      write(dir, 'audits/no-summary.md', FM(withoutSummary));
      write(dir, 'audits/complete.md', FM(COMPLETE));
      expect(evaluateFrontmatterPresence(dir)).toEqual({
        id: 'V-DOC-GOV-02',
        ok: true,
      });
    });
  });

  test('a consumer contract requiring summary reports it under V-DOC-GOV-02 and stays advisory', () => {
    withFixtureDir((dir) => {
      const { summary: _omitted, ...withoutSummary } = COMPLETE;
      write(dir, 'audits/no-summary.md', FM(withoutSummary));
      const contract = { ...BUNDLED_DOC_CONTRACT, lifecycle: { required_keys: [...REQUIRED, 'summary'] } };
      expect(evaluateFrontmatterPresence(dir, contract)).toEqual({
        id: 'V-DOC-GOV-02',
        ok: true,
        detail: 'missing lifecycle frontmatter: audits/no-summary.md (summary)',
      });
    });
  });

  test('carries no detail when every doc has all five required lifecycle keys', () => {
    withFixtureDir((dir) => {
      write(dir, 'audits/complete.md', FM(COMPLETE));
      expect(evaluateFrontmatterPresence(dir)).toEqual({ id: 'V-DOC-GOV-02', ok: true });
    });
  });
});

// ---------------------------------------------------------------------------
// (b) V-DOC-GOV-03 — canonical filename (date-stamp suffix; ADR files exempt)
// ---------------------------------------------------------------------------
describe('findDateStampedFilenames (V-DOC-GOV-03)', () => {
  test('flags a date-stamped filename', () => {
    expect(findDateStampedFilenames(['audits/analysis-foo-2026-05-07.md'])).toEqual([
      'audits/analysis-foo-2026-05-07.md',
    ]);
  });

  test('exempts ADR-*.md and INDEX.md even when the name looks date-stamped', () => {
    expect(
      findDateStampedFilenames(['decisions/ADR-005-something-2026-07-07.md', 'INDEX.md', 'plans/roadmap.md'])
    ).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Root INDEX.md row parsing (shared by V-DOCHEALTH-01/02/03)
// ---------------------------------------------------------------------------
describe('parseRootIndexRows', () => {
  test('parses path/summary/type/status/review_trigger rows, skipping header/separator', () => {
    const content = `# Doc Index

| path | summary | type | status | review_trigger |
|------|---------|------|--------|----------------|
| audits/foo.md | Foo audit | audit | current | on release |
| decisions/ADR-001-x.md | Decision X | adr | accepted | on protocol change |
`;
    const rows = parseRootIndexRows(content);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual({
      path: 'audits/foo.md',
      summary: 'Foo audit',
      type: 'audit',
      status: 'current',
      reviewTrigger: 'on release',
    });
  });
});

// ---------------------------------------------------------------------------
// (b2) appendIndexRowIfAbsent — idempotent row-append primitive (issue #490, ADR-021 D2
// carry-step). Built on parseRootIndexRows (V-INT-02) rather than re-parsing the table.
// End-to-end coverage: a manifest fixture entry's staged row fragment is parsed via the same
// parseRootIndexRows used for the target INDEX.md, then promoted through
// appendIndexRowIfAbsent — not a unit test of the helper in isolation.
// ---------------------------------------------------------------------------
describe('appendIndexRowIfAbsent (ADR-021 D2 carry-step row-append)', () => {
  const FRESH_INDEX = `# Doc Index

| path | summary | type | status | review_trigger |
|------|---------|------|--------|----------------|
`;

  const ROW = {
    path: 'audits/foo.md',
    summary: 'Foo audit',
    type: 'audit',
    status: 'current',
    reviewTrigger: 'on file change',
  };

  test('appends a well-formed 5-column row to a fresh 0-row INDEX.md', () => {
    const result = appendIndexRowIfAbsent(FRESH_INDEX, ROW);
    expect(result.appended).toBe(true);

    const rows = parseRootIndexRows(result.content);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual(ROW);
    // All 5 columns present and non-empty.
    expect(rows[0].path).not.toBe('');
    expect(rows[0].summary).not.toBe('');
    expect(rows[0].type).not.toBe('');
    expect(rows[0].status).not.toBe('');
    expect(rows[0].reviewTrigger).not.toBe('');
  });

  test('idempotent — re-running the identical call on the first call output does not duplicate the row', () => {
    const first = appendIndexRowIfAbsent(FRESH_INDEX, ROW);
    expect(first.appended).toBe(true);
    expect(parseRootIndexRows(first.content)).toHaveLength(1);

    const second = appendIndexRowIfAbsent(first.content, ROW);
    expect(second.appended).toBe(false);
    expect(parseRootIndexRows(second.content)).toHaveLength(1);
    // Content is byte-identical on the no-op second call — no accidental mutation.
    expect(second.content).toBe(first.content);
  });

  test('end-to-end: a staged manifest append_row entry is parsed and promoted intact', () => {
    // Fixture manifest entry, per blackhole-state.md § Staging (ADR-021 D1/D2) schema.
    const manifestEntry = {
      route: 'analyze',
      sub_mode: 'analyze',
      produced_by: 'investigator',
      target_kind: 'append_row',
      target_path: 'documentation/INDEX.md',
    };
    expect(manifestEntry.target_kind).toBe('append_row');
    expect(manifestEntry.target_path).toBe('documentation/INDEX.md');

    // The staged row fragment is a single-row table, parsed with the same parser used for the
    // target file itself (V-INT-02) — never a bespoke ad-hoc split.
    const stagedFragment = `| audits/analysis-issue-465.md | Comparative analysis of blast radius | analysis | current | on file change |\n`;
    const stagedRows = parseRootIndexRows(stagedFragment);
    expect(stagedRows).toHaveLength(1);

    const promoted = appendIndexRowIfAbsent(FRESH_INDEX, stagedRows[0]);
    expect(promoted.appended).toBe(true);

    const finalRows = parseRootIndexRows(promoted.content);
    expect(finalRows).toHaveLength(1);
    expect(finalRows[0]).toEqual(stagedRows[0]);
  });
});

// ---------------------------------------------------------------------------
// (c) V-DOCHEALTH-01 — dangling INDEX.md rows (blocking). Issue #832 (ADR-031 Phase 2)
// retargets this primitive onto the shared `DocIndexDiff` shape (doc-index-generate.ts) — the
// exclusion behavior (decisions/**, INDEX.md, milestones/_archived/**) now lives entirely in
// `buildDocIndexRows`'s own walk and is covered by doc-index-generate.test.ts, not restated here.
// ---------------------------------------------------------------------------
describe('findDanglingIndexRows (V-DOCHEALTH-01)', () => {
  test('is the diff\'s own dangling bucket', () => {
    const diff = { dangling: ['audits/missing.md'], orphan: [], stale: [] };
    expect(findDanglingIndexRows(diff)).toEqual(['audits/missing.md']);
  });

  test('empty when the diff has no dangling paths', () => {
    const diff = { dangling: [], orphan: [], stale: [] };
    expect(findDanglingIndexRows(diff)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// (d) V-DOCHEALTH-02 — orphan files (blocking). Same retarget as (c) above.
// ---------------------------------------------------------------------------
describe('findOrphanDocs (V-DOCHEALTH-02)', () => {
  test('is the diff\'s own orphan bucket', () => {
    const diff = { dangling: [], orphan: ['audits/orphan.md'], stale: [] };
    expect(findOrphanDocs(diff)).toEqual(['audits/orphan.md']);
  });

  test('empty when the diff has no orphan paths', () => {
    const diff = { dangling: [], orphan: [], stale: [] };
    expect(findOrphanDocs(diff)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// (e) V-DOCHEALTH-03 — aggregated thresholds, each crossed + an under-threshold case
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

describe('evaluateDocTreeHealth review_trigger grammar lint (V-DOCHEALTH-03, advisory)', () => {
  const fm = (trigger: string): string =>
    FM({ type: 'plan', status: 'current', review_trigger: trigger, created: '2026-01-01', last_updated: '2026-01-01' });

  test('a malformed issue-keyed trigger is reported but never blocks', () => {
    withFixtureDir((dir) => {
      write(dir, 'plans/bad.md', fm('"when #5228 closes"'));
      const result = evaluateDocTreeHealth(dir);
      expect(result.id).toBe('V-DOCHEALTH-03');
      expect(result.ok).toBe(true);
      expect(result.detail).toContain('review_trigger not in grammar');
      expect(result.detail).toContain('plans/bad.md');
    });
  });

  test('a well-formed trigger and enum values add no detail', () => {
    withFixtureDir((dir) => {
      write(dir, 'plans/good.md', fm('"on issue-close #12"'));
      write(dir, 'plans/enum.md', fm('"on file change"'));
      const result = evaluateDocTreeHealth(dir);
      expect(result.ok).toBe(true);
      expect(result.detail).toBeUndefined();
    });
  });
});

describe('findAdrsMissingIndexRow (V-DOCHEALTH-03, advisory)', () => {
  const adr = FM({ type: 'adr', status: 'accepted' });
  const INDEX_HEAD = '| path | summary | type | status | review_trigger |\n|---|---|---|---|---|\n';

  test('flags an ADR file whose id appears in INDEX.md only in prose', () => {
    withFixtureDir((dir) => {
      write(dir, 'decisions/ADR-070-x.md', adr);
      write(dir, 'decisions/INDEX.md', `${INDEX_HEAD}\nADR-070 is taken by another record.\n`);
      expect(findAdrsMissingIndexRow(dir)).toEqual(['ADR-070-x.md']);
    });
  });

  test('a table row carrying the id, bare or as a link, counts as present', () => {
    withFixtureDir((dir) => {
      write(dir, 'decisions/ADR-070-x.md', adr);
      write(dir, 'decisions/ADR-071-y.md', adr);
      write(
        dir,
        'decisions/INDEX.md',
        `| ADR | Title | Status | Date |\n|---|---|---|---|\n| ADR-070 | x | accepted | 2026-01-01 |\n| [ADR-071](./ADR-071-y.md) | y | accepted | 2026-01-01 |\n`,
      );
      expect(findAdrsMissingIndexRow(dir)).toEqual([]);
    });
  });

  test('returns [] when decisions/ or its INDEX.md is absent', () => {
    withFixtureDir((dir) => {
      expect(findAdrsMissingIndexRow(dir)).toEqual([]);
      write(dir, 'decisions/ADR-070-x.md', adr);
      expect(findAdrsMissingIndexRow(dir)).toEqual([]);
    });
  });

  test('evaluateDocTreeHealth reports the gap as advisory detail, never blocking', () => {
    withFixtureDir((dir) => {
      write(dir, 'decisions/ADR-070-x.md', adr);
      write(dir, 'decisions/INDEX.md', `${INDEX_HEAD}`);
      const result = evaluateDocTreeHealth(dir);
      expect(result.ok).toBe(true);
      expect(result.detail).toContain('ADR files with no decisions/INDEX.md row: ADR-070-x.md');
    });
  });
});

describe('evaluateDocTreeHealth root INDEX row ceiling (foreign-index guard)', () => {
  const ceiling = DOC_HEALTH_THRESHOLDS.rootIndexRowCeiling;
  const rows = (n: number): string => Array.from({ length: n }, (_, i) => `| a/doc-${i}.md | s | audit | current | on release |`).join('\n');

  test('a blackhole-shaped index over the ceiling still reports the row count', () => {
    withFixtureDir((dir) => {
      const n = ceiling + 1;
      write(dir, 'INDEX.md', `# Index\n\n| path | summary | type | status | review_trigger |\n|------|---------|------|--------|----------------|\n${rows(n)}\n`);
      expect(evaluateDocTreeHealth(dir).detail).toContain(`INDEX.md row count ${n} exceeds ${ceiling}`);
    });
  });

  test('a foreign-header index is not row-counted and the detail says so', () => {
    withFixtureDir((dir) => {
      write(dir, 'INDEX.md', `# Docs\n\n| doc | owner | kind | state | when |\n|---|---|---|---|---|\n${rows(ceiling + 100)}\n`);
      const detail = evaluateDocTreeHealth(dir).detail ?? '';
      expect(detail).not.toContain('row count');
      expect(detail).toContain('foreign root INDEX, row ceiling not evaluated');
    });
  });
});

// ---------------------------------------------------------------------------
// (f) documentation/INDEX.md absent → V-DOCHEALTH-01/02 SKIP, no read attempted.
// Fixture directory only — never the live tree (see plan Execution Strategy #3): the live
// tree's current absence of INDEX.md is sibling #463's job to resolve, not a fact to bake
// into this assertion.
// ---------------------------------------------------------------------------
describe('runChecks against a fixture tree lacking INDEX.md', () => {
  test('V-DOCHEALTH-01 and V-DOCHEALTH-02 SKIP (ok:true) when INDEX.md is absent', () => {
    withFixtureDir((dir) => {
      write(dir, 'audits/foo.md', FM({ type: 'audit', status: 'current' }));
      // No INDEX.md written — this is the fixture under test.
      expect(fs.existsSync(path.join(dir, 'INDEX.md'))).toBe(false);

      // runChecks() itself always targets the production documentation/ tree (it is
      // glob-discovered with no args, matching every other *.check.ts domain module), so the
      // SKIP branch is exercised directly via the same evaluate* logic runChecks() calls,
      // against this fixture dir.
      expect(evaluateIndexDangling(dir)).toEqual({ id: 'V-DOCHEALTH-01', ok: true });
      expect(evaluateOrphanFiles(dir)).toEqual({ id: 'V-DOCHEALTH-02', ok: true });
    });
  });
});

// ---------------------------------------------------------------------------
// Integration smoke test — runChecks() against the real repo. Structural shape only (5
// results, correct ids in contract order); does not bake in *why* any result is ok:true, per
// Execution Strategy #3.
// ---------------------------------------------------------------------------
describe('runChecks (real repo, structural shape)', () => {
  test('returns exactly the 6 contract CheckResults, all non-blocking on the current tree', () => {
    const results = runChecks();
    expect(results.map((r) => r.id)).toEqual([
      'V-DOC-GOV-02',
      'V-DOC-GOV-03',
      'V-DOCHEALTH-01',
      'V-DOCHEALTH-02',
      'V-DOCHEALTH-03',
      'V-DOCHEALTH-04',
    ]);
    expect(results.every((r) => r.ok)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// (g) doc-governance.md's stated threshold numbers match facts.ts's exported constants —
// numeric-fact SSOT (Codebase Conventions), never independently hardcoded and eyeballed.
// ---------------------------------------------------------------------------
describe('doc-governance.md threshold prose matches facts.ts DOC_HEALTH_THRESHOLDS', () => {
  test('all 4 thresholds are stated in prose and agree with the live constants', () => {
    const content = fs.readFileSync(path.join(root, 'src/references/doc-governance.md'), 'utf-8');

    const lineCeiling = content.match(/(\d+)-line single-doc ceiling/);
    const rowCeiling = content.match(/(\d+)-row root-INDEX ceiling/);
    const treeAdvisory = content.match(/(\d+)-file tree-size advisory/);
    const deprecationWindow = content.match(/(\d+)-day deprecation window/);

    expect(lineCeiling).not.toBeNull();
    expect(rowCeiling).not.toBeNull();
    expect(treeAdvisory).not.toBeNull();
    expect(deprecationWindow).not.toBeNull();

    expect(Number(lineCeiling![1])).toBe(DOC_HEALTH_THRESHOLDS.singleDocLineCeiling);
    expect(Number(rowCeiling![1])).toBe(DOC_HEALTH_THRESHOLDS.rootIndexRowCeiling);
    expect(Number(treeAdvisory![1])).toBe(DOC_HEALTH_THRESHOLDS.treeSizeAdvisory);
    expect(Number(deprecationWindow![1])).toBe(DOC_HEALTH_THRESHOLDS.deprecationWindowDays);
  });

  test('both new sections are present', () => {
    const content = fs.readFileSync(path.join(root, 'src/references/doc-governance.md'), 'utf-8');
    expect(content).toContain('## Doc-Tree Health Signal');
    expect(content).toContain('## INDEX.md Maintenance');
  });
});

// ---------------------------------------------------------------------------
// (h) Issue #832 (ADR-031 Phase 2) — evaluateStaleIndexContent: the round-trip parity signal
// retired from evaluateGeneratedIndexParity (Phase 1, advisory-only) is retargeted into a new
// blocking V-DOCHEALTH-04 check, sharing one diff (`diffDocIndexRows`, doc-index-generate.ts)
// with the retargeted V-DOCHEALTH-01/02 checks below rather than a second comparison (V-INT-02).
// ---------------------------------------------------------------------------
describe('evaluateDocTreeHealth status vocabulary lint (V-DOCHEALTH-03, advisory)', () => {
  const fm = (status: string): string =>
    FM({ type: 'plan', status, review_trigger: '"on release"', created: '2026-01-01', last_updated: '2026-01-01' });

  test('a non-enum status is listed, an ADR with its own enum is not, and the result stays ok', () => {
    withFixtureDir((dir) => {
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
    withFixtureDir((dir) => {
      write(
        dir,
        'plans/done.md',
        FM({ type: 'plan', status: 'archived', outcome: 'implemented', summary: JSON.stringify('A plan'), review_trigger: '"on release"', created: '2026-01-01', last_updated: '2026-01-01' })
      );
      write(
        dir,
        'INDEX.md',
        '# Documentation Index\n\n| path | summary | type | status | review_trigger |\n|------|---------|------|--------|----------------|\n| plans/done.md | A plan | plan | archived | on release |\n'
      );
      expect(evaluateIndexDangling(dir).ok).toBe(true);
      expect(evaluateOrphanFiles(dir).ok).toBe(true);
      expect(evaluateStaleIndexContent(dir).ok).toBe(true);
      expect(evaluateDocTreeHealth(dir).detail).toBeUndefined();
    });
  });
});

describe('evaluateStaleIndexContent (V-DOCHEALTH-04, blocking)', () => {
  test('ok:true when generated output matches committed INDEX.md', () => {
    withFixtureDir((dir) => {
      write(
        dir,
        'audits/foo.md',
        FM({ type: 'audit', status: 'current', summary: JSON.stringify('An audit doc'), review_trigger: JSON.stringify('on release') })
      );
      write(
        dir,
        'INDEX.md',
        '# Documentation Index\n\n| path | summary | type | status | review_trigger |\n|------|---------|------|--------|----------------|\n| audits/foo.md | An audit doc | audit | current | on release |\n'
      );
      expect(evaluateStaleIndexContent(dir)).toEqual({ id: 'V-DOCHEALTH-04', ok: true });
    });
  });

  test('ok:false with a detail naming the differing path when the frontmatter summary diverges from the committed row', () => {
    withFixtureDir((dir) => {
      write(
        dir,
        'audits/foo.md',
        FM({ type: 'audit', status: 'current', summary: JSON.stringify('The correct summary'), review_trigger: JSON.stringify('on release') })
      );
      write(
        dir,
        'INDEX.md',
        '# Documentation Index\n\n| path | summary | type | status | review_trigger |\n|------|---------|------|--------|----------------|\n| audits/foo.md | A stale summary | audit | current | on release |\n'
      );
      const result = evaluateStaleIndexContent(dir);
      expect(result.ok).toBe(false);
      expect(result.id).toBe('V-DOCHEALTH-04');
      expect(result.detail).toContain('audits/foo.md');
    });
  });

  test('SKIP (ok:true) when INDEX.md is absent', () => {
    withFixtureDir((dir) => {
      write(dir, 'audits/foo.md', FM({ type: 'audit', status: 'current' }));
      expect(evaluateStaleIndexContent(dir)).toEqual({ id: 'V-DOCHEALTH-04', ok: true });
    });
  });
});

// ---------------------------------------------------------------------------
// (i) Regression coverage for the V-DOCHEALTH-01/02 retarget (issue #832) — the fixture-dir
// level `evaluate*` functions must still fire under the same real conditions as before the
// diff-based retarget, not only at the pure-array `find*` unit level above.
// ---------------------------------------------------------------------------
describe('evaluateIndexDangling / evaluateOrphanFiles retarget regression (issue #832)', () => {
  test('V-DOCHEALTH-01 still fires on a committed row pointing at a deleted file', () => {
    withFixtureDir((dir) => {
      write(
        dir,
        'audits/foo.md',
        FM({ type: 'audit', status: 'current', summary: JSON.stringify('s'), review_trigger: JSON.stringify('on release') })
      );
      write(
        dir,
        'INDEX.md',
        '# Documentation Index\n\n| path | summary | type | status | review_trigger |\n|------|---------|------|--------|----------------|\n| audits/foo.md | s | audit | current | on release |\n| audits/deleted.md | gone | audit | current | on release |\n'
      );
      const result = evaluateIndexDangling(dir);
      expect(result.ok).toBe(false);
      expect(result.detail).toContain('audits/deleted.md');
    });
  });

  test('V-DOCHEALTH-02 still fires on a file with no INDEX.md row', () => {
    withFixtureDir((dir) => {
      write(
        dir,
        'audits/foo.md',
        FM({ type: 'audit', status: 'current', summary: JSON.stringify('s'), review_trigger: JSON.stringify('on release') })
      );
      write(
        dir,
        'audits/unindexed.md',
        FM({ type: 'audit', status: 'current', summary: JSON.stringify('u'), review_trigger: JSON.stringify('on release') })
      );
      write(
        dir,
        'INDEX.md',
        '# Documentation Index\n\n| path | summary | type | status | review_trigger |\n|------|---------|------|--------|----------------|\n| audits/foo.md | s | audit | current | on release |\n'
      );
      const result = evaluateOrphanFiles(dir);
      expect(result.ok).toBe(false);
      expect(result.detail).toContain('audits/unindexed.md');
    });
  });
});

describe('findStaleIndexRows (V-DOCHEALTH-04 primitive)', () => {
  test('flags a path present in both sides whose content differs on any of the four compared fields', () => {
    const diff = { dangling: [], orphan: [], stale: ['audits/foo.md'] };
    expect(findStaleIndexRows(diff)).toEqual(['audits/foo.md']);
  });
});

describe('evaluateDocTreeHealth lifecycle sweep advisory (queueJsonPath)', () => {
  test('reports stale current plans and archived open plans when queueJsonPath exists, without duplicating non_enum', () => {
    withFixtureDir((dir) => {
      write(dir, 'plans/stale.md', FM({ type: 'plan', status: 'draft', issue: '10', review_trigger: '"on release"', created: '2026-01-01', last_updated: '2026-01-01' }));
      write(dir, 'plans/open-archived.md', FM({ type: 'plan', status: 'archived', issue: '11', review_trigger: '"on release"', created: '2026-01-01', last_updated: '2026-01-01' }));
      const queuePath = path.join(dir, 'queue.json');
      fs.writeFileSync(
        queuePath,
        JSON.stringify({
          issues: {
            '10': { status: 'merged' },
            '11': { status: 'ready' },
          },
        }),
      );

      const result = evaluateDocTreeHealth(dir, queuePath);
      expect(result.id).toBe('V-DOCHEALTH-03');
      expect(result.ok).toBe(true);
      expect(result.detail).toContain('plans/stale.md (#10 merged)');
      expect(result.detail).toContain('plans/open-archived.md (#11 ready)');
      const nonEnumMatches = (result.detail ?? '').match(/status outside current\|deprecated\|archived/g) ?? [];
      expect(nonEnumMatches).toHaveLength(1);
    });
  });

  test('ignores missing queueJsonPath cleanly', () => {
    withFixtureDir((dir) => {
      write(dir, 'plans/ok.md', FM({ type: 'plan', status: 'current', issue: '10', review_trigger: '"on release"', created: '2026-01-01', last_updated: '2026-01-01' }));
      const result = evaluateDocTreeHealth(dir, path.join(dir, 'missing-queue.json'));
      expect(result).toEqual({ id: 'V-DOCHEALTH-03', ok: true });
    });
  });
});
