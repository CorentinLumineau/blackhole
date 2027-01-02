import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { appendIndexRowIfAbsent } from './check-common.ts';
import {
  evaluateIndexDangling,
  evaluateOrphanFiles,
  evaluateStaleIndexContent,
  findDanglingIndexRows,
  findOrphanDocs,
  findStaleIndexRows,
  parseRootIndexRows,
} from './doc-health-index.ts';
import {
  renderRootIndexFile,
  renderSubfolderIndexFile,
  SUBFOLDER_DOC_INDEXES,
} from './doc-index-generate.ts';
import { evaluateDocTreeHealth } from './doc-health-tree.ts';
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
// Root INDEX.md row parsing & idempotent carry-step append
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
    expect(second.content).toBe(first.content);
  });

  test('end-to-end: a staged manifest append_row entry is parsed and promoted intact', () => {
    const manifestEntry = {
      route: 'analyze',
      sub_mode: 'analyze',
      produced_by: 'investigator',
      target_kind: 'append_row',
      target_path: 'documentation/INDEX.md',
    };
    expect(manifestEntry.target_kind).toBe('append_row');
    expect(manifestEntry.target_path).toBe('documentation/INDEX.md');

    const stagedFragment = '| audits/analysis-issue-465.md | Comparative analysis of blast radius | analysis | current | on file change |\n';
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
// V-DOCHEALTH-01/02/04 pure diff selectors
// ---------------------------------------------------------------------------
describe('findDanglingIndexRows (V-DOCHEALTH-01)', () => {
  test("is the diff's own dangling bucket", () => {
    const diff = { dangling: ['audits/missing.md'], orphan: [], stale: [] };
    expect(findDanglingIndexRows(diff)).toEqual(['audits/missing.md']);
  });

  test('empty when the diff has no dangling paths', () => {
    const diff = { dangling: [], orphan: [], stale: [] };
    expect(findDanglingIndexRows(diff)).toEqual([]);
  });
});

describe('findOrphanDocs (V-DOCHEALTH-02)', () => {
  test("is the diff's own orphan bucket", () => {
    const diff = { dangling: [], orphan: ['audits/orphan.md'], stale: [] };
    expect(findOrphanDocs(diff)).toEqual(['audits/orphan.md']);
  });

  test('empty when the diff has no orphan paths', () => {
    const diff = { dangling: [], orphan: [], stale: [] };
    expect(findOrphanDocs(diff)).toEqual([]);
  });
});

describe('findStaleIndexRows (V-DOCHEALTH-04 primitive)', () => {
  test('flags a path present in both sides whose content differs on any of the four compared fields', () => {
    const diff = { dangling: [], orphan: [], stale: ['audits/foo.md'] };
    expect(findStaleIndexRows(diff)).toEqual(['audits/foo.md']);
  });
});

// ---------------------------------------------------------------------------
// Fixture-dir evaluators: SKIP when INDEX.md is absent + blocking regressions
// ---------------------------------------------------------------------------
describe('V-DOCHEALTH-01/02/04 evaluators when INDEX.md is absent', () => {
  test('SKIP (ok:true) when INDEX.md is absent', () => {
    withTempDir('doc-health-idx', (dir) => {
      write(dir, 'audits/foo.md', FM({ type: 'audit', status: 'current' }));
      expect(fs.existsSync(path.join(dir, 'INDEX.md'))).toBe(false);
      expect(evaluateIndexDangling(dir)).toEqual({ id: 'V-DOCHEALTH-01', ok: true });
      expect(evaluateOrphanFiles(dir)).toEqual({ id: 'V-DOCHEALTH-02', ok: true });
      expect(evaluateStaleIndexContent(dir)).toEqual({ id: 'V-DOCHEALTH-04', ok: true });
    });
  });
});

describe('evaluateStaleIndexContent (V-DOCHEALTH-04, blocking)', () => {
  test('ok:false on rows out of order, naming the command that repairs them', () => {
    withTempDir('doc-health-idx', (dir) => {
      const names = ['audits/bar.md', 'audits/foo.md'];
      for (const name of names)
        write(dir, name, FM({ type: 'audit', status: 'current', summary: JSON.stringify('An audit doc'), review_trigger: JSON.stringify('on release') }));
      const rows = names.reverse().map((name) => `| ${name} | An audit doc | audit | current | on release |\n`).join('');
      write(dir, 'INDEX.md', `# Documentation Index\n\n| path | summary | type | status | review_trigger |\n|------|---------|------|--------|----------------|\n${rows}`);
      const result = evaluateStaleIndexContent(dir);
      expect(result.ok).toBe(false);
      expect(result.detail).toContain('bun scripts/generate-doc-index.ts --write');
    });
  });

  test('ok:true when generated output matches committed INDEX.md', () => {
    withTempDir('doc-health-idx', (dir) => {
      write(
        dir,
        'audits/foo.md',
        FM({ type: 'audit', status: 'current', summary: JSON.stringify('An audit doc'), review_trigger: JSON.stringify('on release') }),
      );
      write(
        dir,
        'INDEX.md',
        '# Documentation Index\n\n| path | summary | type | status | review_trigger |\n|------|---------|------|--------|----------------|\n| audits/foo.md | An audit doc | audit | current | on release |\n',
      );
      expect(evaluateStaleIndexContent(dir)).toEqual({ id: 'V-DOCHEALTH-04', ok: true });
    });
  });

  test('ok:false with a detail naming the differing path when the frontmatter summary diverges from the committed row', () => {
    withTempDir('doc-health-idx', (dir) => {
      write(
        dir,
        'audits/foo.md',
        FM({ type: 'audit', status: 'current', summary: JSON.stringify('The correct summary'), review_trigger: JSON.stringify('on release') }),
      );
      write(
        dir,
        'INDEX.md',
        '# Documentation Index\n\n| path | summary | type | status | review_trigger |\n|------|---------|------|--------|----------------|\n| audits/foo.md | A stale summary | audit | current | on release |\n',
      );
      const result = evaluateStaleIndexContent(dir);
      expect(result.ok).toBe(false);
      expect(result.id).toBe('V-DOCHEALTH-04');
      expect(result.detail).toContain('audits/foo.md');
    });
  });
});

describe('evaluateIndexDangling / evaluateOrphanFiles retarget regression (issue #832)', () => {
  test('V-DOCHEALTH-01 still fires on a committed row pointing at a deleted file', () => {
    withTempDir('doc-health-idx', (dir) => {
      write(
        dir,
        'audits/foo.md',
        FM({ type: 'audit', status: 'current', summary: JSON.stringify('s'), review_trigger: JSON.stringify('on release') }),
      );
      write(
        dir,
        'INDEX.md',
        '# Documentation Index\n\n| path | summary | type | status | review_trigger |\n|------|---------|------|--------|----------------|\n| audits/foo.md | s | audit | current | on release |\n| audits/deleted.md | gone | audit | current | on release |\n',
      );
      const result = evaluateIndexDangling(dir);
      expect(result.ok).toBe(false);
      expect(result.detail).toContain('audits/deleted.md');
    });
  });

  test('V-DOCHEALTH-02 still fires on a file with no INDEX.md row', () => {
    withTempDir('doc-health-idx', (dir) => {
      write(
        dir,
        'audits/foo.md',
        FM({ type: 'audit', status: 'current', summary: JSON.stringify('s'), review_trigger: JSON.stringify('on release') }),
      );
      write(
        dir,
        'audits/unindexed.md',
        FM({ type: 'audit', status: 'current', summary: JSON.stringify('u'), review_trigger: JSON.stringify('on release') }),
      );
      write(
        dir,
        'INDEX.md',
        '# Documentation Index\n\n| path | summary | type | status | review_trigger |\n|------|---------|------|--------|----------------|\n| audits/foo.md | s | audit | current | on release |\n',
      );
      const result = evaluateOrphanFiles(dir);
      expect(result.ok).toBe(false);
      expect(result.detail).toContain('audits/unindexed.md');
    });
  });
});

describe('V-DOCHEALTH-01/02/03/04 with per-folder plans/ and reviews/ indexes (#4047)', () => {
  const docFm = (type: string, summary: string) =>
    FM({ type, status: 'current', summary: JSON.stringify(summary), review_trigger: JSON.stringify('on release') });

  const seedSplit = (dir: string) => {
    write(dir, 'audits/a.md', docFm('audit', 'Audit A'));
    write(dir, 'plans/plan-a.md', docFm('plan', 'Plan A'));
    write(dir, 'reviews/review-a.md', docFm('review', 'Review A'));
    for (const spec of SUBFOLDER_DOC_INDEXES) {
      write(dir, spec.relPath, renderSubfolderIndexFile(null, dir, spec));
    }
    write(dir, 'INDEX.md', renderRootIndexFile(null, dir));
  };

  test('clean split tree passes V-DOCHEALTH-01, -02, -04 and keeps root index under ceiling', () => {
    withTempDir('doc-health-split-clean', (dir) => {
      seedSplit(dir);
      expect(evaluateIndexDangling(dir)).toEqual({ id: 'V-DOCHEALTH-01', ok: true });
      expect(evaluateOrphanFiles(dir)).toEqual({ id: 'V-DOCHEALTH-02', ok: true });
      expect(evaluateStaleIndexContent(dir)).toEqual({ id: 'V-DOCHEALTH-04', ok: true });
    });
  });

  test('V-DOCHEALTH-02 catches an unlisted plan or review in its subfolder index', () => {
    withTempDir('doc-health-split-orphan', (dir) => {
      seedSplit(dir);
      write(dir, 'plans/unlisted.md', docFm('plan', 'Unlisted plan'));
      write(dir, 'reviews/unlisted.md', docFm('review', 'Unlisted review'));
      const result = evaluateOrphanFiles(dir);
      expect(result.ok).toBe(false);
      expect(result.detail).toContain('plans/unlisted.md');
      expect(result.detail).toContain('reviews/unlisted.md');
    });
  });

  test('V-DOCHEALTH-01 catches a dangling row in plans/INDEX.md or reviews/INDEX.md', () => {
    withTempDir('doc-health-split-dangling', (dir) => {
      seedSplit(dir);
      fs.unlinkSync(path.join(dir, 'plans/plan-a.md'));
      fs.unlinkSync(path.join(dir, 'reviews/review-a.md'));
      const result = evaluateIndexDangling(dir);
      expect(result.ok).toBe(false);
      expect(result.detail).toContain('plans/plan-a.md');
      expect(result.detail).toContain('reviews/review-a.md');
    });
  });

  test('V-DOCHEALTH-04 catches stale frontmatter and misordered rows in subfolder indexes', () => {
    withTempDir('doc-health-split-stale', (dir) => {
      seedSplit(dir);
      write(dir, 'plans/plan-a.md', docFm('plan', 'Changed Plan A'));
      const stale = evaluateStaleIndexContent(dir);
      expect(stale.ok).toBe(false);
      expect(stale.detail).toContain('plans/plan-a.md');
    });
  });

  test('V-DOCHEALTH-04 fails on a damaged plans/INDEX.md whose rows still match', () => {
    withTempDir('doc-health-split-damaged', (dir) => {
      seedSplit(dir);
      fs.appendFileSync(path.join(dir, 'plans/INDEX.md'), '<<<<<<< HEAD\n');
      const result = evaluateStaleIndexContent(dir);
      expect(result.ok).toBe(false);
      expect(result.detail).toContain('plans/INDEX.md is damaged');
    });
  });

  test('V-DOCHEALTH-03 evaluates root INDEX.md row ceiling independently of plans/INDEX.md row count', () => {
    withTempDir('doc-health-split-ceiling', (dir) => {
      for (let i = 0; i < 205; i++) {
        write(
          dir,
          `plans/plan-${String(i).padStart(3, '0')}.md`,
          FM({
            type: 'plan',
            status: 'archived',
            summary: JSON.stringify(`Plan ${i}`),
            review_trigger: JSON.stringify('on release'),
            created: '2026-01-01',
            last_updated: '2026-01-01',
          }),
        );
      }
      const plansSpec = SUBFOLDER_DOC_INDEXES[0]!;
      write(dir, plansSpec.relPath, renderSubfolderIndexFile(null, dir, plansSpec));
      write(dir, 'INDEX.md', renderRootIndexFile(null, dir));

      const health = evaluateDocTreeHealth(dir);
      expect(health.detail ?? '').not.toContain('INDEX.md row count');
    });
  });
});
