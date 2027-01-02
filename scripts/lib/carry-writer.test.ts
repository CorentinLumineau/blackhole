import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { BUNDLED_DOC_CONTRACT } from './doc-contract.ts';
import { supportsSymlinks, withTempDir } from './test-fixtures.ts';
import {
  executeCarryPlan,
  regenerateRootDocIndex,
  shouldRegenerateRootIndex,
  writeCarryTarget,
  type PlannedCarryEntry,
} from './carry-writer.ts';

const DEFAULT_ARCHIVE_RULE = BUNDLED_DOC_CONTRACT.archive;

describe('writeCarryTarget', () => {
  test('creates missing parent directories and writes content', () => {
    withTempDir('carry-writer-ok', (dir) => {
      const target = path.join(dir, 'documentation/plans/new-plan.md');
      expect(writeCarryTarget(target, '# Plan\n')).toEqual({ ok: true });
      expect(fs.readFileSync(target, 'utf-8')).toBe('# Plan\n');
    });
  });

  test('returns { ok: false, message } without throwing on ENOTDIR', () => {
    withTempDir('carry-writer-enotdir', (dir) => {
      fs.writeFileSync(path.join(dir, 'documentation'), 'plain file');
      const result = writeCarryTarget(path.join(dir, 'documentation/plans/x.md'), '# Plan\n');
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.message.length).toBeGreaterThan(0);
    });
  });
});

describe('shouldRegenerateRootIndex', () => {
  test('triggers only for new_file targets under root documentation/ outside documentation/decisions/', () => {
    expect(shouldRegenerateRootIndex({ target_kind: 'new_file', target_path: 'documentation/plans/x.md' })).toBe(true);
    expect(shouldRegenerateRootIndex({ target_kind: 'new_file', target_path: './documentation/plans/x.md' })).toBe(true);
    expect(shouldRegenerateRootIndex({ target_kind: 'new_file', target_path: 'documentation/guide.md' })).toBe(true);
    expect(shouldRegenerateRootIndex({ target_kind: 'new_file', target_path: 'documentation/decisions/ADR-001.md' })).toBe(false);
    expect(shouldRegenerateRootIndex({ target_kind: 'new_file', target_path: './documentation/decisions/ADR-001.md' })).toBe(false);
    expect(shouldRegenerateRootIndex({ target_kind: 'new_file', target_path: 'ARCHITECTURE.md' })).toBe(false);
    expect(shouldRegenerateRootIndex({ target_kind: 'new_file', target_path: 'services/x/documentation/guide.md' })).toBe(false);
    expect(shouldRegenerateRootIndex({ target_kind: 'append_row', target_path: 'documentation/plans/x.md' })).toBe(false);
  });
});

describe('regenerateRootDocIndex', () => {
  test('writes documentation/INDEX.md for valid promoted docs and records it in carriedPaths', () => {
    withTempDir('carry-writer-regen-ok', (repoRoot) => {
      const planPath = path.join(repoRoot, 'documentation/plans/plan-1.md');
      fs.mkdirSync(path.dirname(planPath), { recursive: true });
      fs.writeFileSync(
        planPath,
        '---\ntype: plan\nsummary: "Plan 1 summary"\nstatus: current\nreview_trigger: "on file change"\n---\n# Plan 1\n',
      );
      const carriedPaths: string[] = [];
      const skipped: Array<{ index: number; reason: string }> = [];

      regenerateRootDocIndex(repoRoot, undefined, DEFAULT_ARCHIVE_RULE, carriedPaths, skipped);

      expect(skipped).toEqual([]);
      expect(carriedPaths).toEqual(['documentation/INDEX.md']);
      const indexContent = fs.readFileSync(path.join(repoRoot, 'documentation/INDEX.md'), 'utf-8');
      expect(indexContent).toContain('plans/plan-1.md');
    });
  });

  test('returns a note, not a skipped entry, when documentation/INDEX.md is foreign', () => {
    withTempDir('carry-writer-regen-foreign', (repoRoot) => {
      const indexPath = path.join(repoRoot, 'documentation/INDEX.md');
      fs.mkdirSync(path.dirname(indexPath), { recursive: true });
      const foreign = '# Docs\n\nCustom prose index.\n\n| File | Notes |\n|---|---|\n| [a](./a.md) | note |\n';
      fs.writeFileSync(indexPath, foreign);
      const carriedPaths: string[] = [];
      const skipped: Array<{ index: number; reason: string }> = [];

      const note = regenerateRootDocIndex(repoRoot, undefined, DEFAULT_ARCHIVE_RULE, carriedPaths, skipped);

      expect(carriedPaths).toEqual([]);
      expect(skipped).toEqual([]);
      expect(note).toContain('not a blackhole-generated index');
      expect(fs.readFileSync(indexPath, 'utf-8')).toBe(foreign);
    });
  });

  test('keeps a note and leaves bytes unchanged for a foreign header even under "# Documentation Index" or Setext underlines (#4032)', () => {
    const cases = [
      '# Documentation Index\n\n| Path | Summary | Type | Status | Review trigger |\n|---|---|---|---|---|\n| [a.md](a.md) | hand-written | doc | current | quarterly |\n',
      'Documentation Index\n===================\n\nCustom index prose.\n',
      'My Docs\n=======\n\n| File | Notes |\n|---|---|\n| [a](./a.md) | note |\n',
    ];
    for (const foreign of cases) {
      withTempDir('carry-writer-regen-foreign-header', (repoRoot) => {
        const indexPath = path.join(repoRoot, 'documentation/INDEX.md');
        fs.mkdirSync(path.dirname(indexPath), { recursive: true });
        fs.writeFileSync(indexPath, foreign);
        const carriedPaths: string[] = [];
        const skipped: Array<{ index: number; reason: string }> = [];

        const note = regenerateRootDocIndex(repoRoot, undefined, DEFAULT_ARCHIVE_RULE, carriedPaths, skipped);

        expect(carriedPaths).toEqual([]);
        expect(skipped).toEqual([]);
        expect(note).toContain('not a blackhole-generated index');
        expect(fs.readFileSync(indexPath, 'utf-8')).toBe(foreign);
      });
    }
  });

  test.each([
    [
      'leftover <<<<<<< HEAD in blackhole index',
      '# Documentation Index\n\n| path | summary | type | status | review_trigger |\n|------|---------|------|--------|----------------|\n| a.md | s | doc | current | x |\n<<<<<<< HEAD\n',
    ],
    [
      'diff3 ||||||| base inside blackhole table',
      '# Documentation Index\n\n| path | summary | type | status | review_trigger |\n|------|---------|------|--------|----------------|\n| a.md | s | doc | current | x |\n||||||| base\n| b.md | s | doc | current | x |\n',
    ],
    [
      'closing >>>>>>> marker with CRLF',
      '# Documentation Index\r\n\r\n| path | summary | type | status | review_trigger |\r\n|------|---------|------|--------|----------------|\r\n| a.md | s | doc | current | x |\r\n>>>>>>> origin/main\r\n',
    ],
    [
      'conflict markers in a foreign index',
      '# Docs\n\n| Path | Summary |\n|---|---|\n<<<<<<< HEAD\n| a.md | s |\n=======\n| b.md | s |\n>>>>>>> origin/main\n',
    ],
    [
      'leftover ======= inside a blackhole table',
      '# Documentation Index\n\n| path | summary | type | status | review_trigger |\n|------|---------|------|--------|----------------|\n| a.md | s | doc | current | x |\n=======\n| b.md | s | doc | current | x |\n',
    ],
    [
      'leftover ======= after a blank line in a foreign index',
      '# Docs\n\n=======\n\n| File | Notes |\n|---|---|\n| [a](./a.md) | note |\n',
    ],
    [
      'conflict-marker-size > 7 (======== after blank line)',
      '# Docs\n\n========\n\n| File | Notes |\n|---|---|\n| [a](./a.md) | note |\n',
    ],
  ])('records a skipped entry (not a note) when documentation/INDEX.md has conflict markers: %s (#4032)', (_label, damaged) => {
    withTempDir('carry-writer-regen-conflict', (repoRoot) => {
      const indexPath = path.join(repoRoot, 'documentation/INDEX.md');
      fs.mkdirSync(path.dirname(indexPath), { recursive: true });
      fs.writeFileSync(indexPath, damaged);
      const carriedPaths: string[] = [];
      const skipped: Array<{ index: number; reason: string }> = [];

      const note = regenerateRootDocIndex(repoRoot, undefined, DEFAULT_ARCHIVE_RULE, carriedPaths, skipped);

      expect(carriedPaths).toEqual([]);
      expect(note).toBeNull();
      expect(skipped).toHaveLength(1);
      expect(skipped[0]!.index).toBe(-1);
      expect(skipped[0]!.reason).toContain('conflict marker');
      expect(fs.readFileSync(indexPath, 'utf-8')).toBe(damaged);
    });
  });

  test.each([
    [
      'stray non-table line after the table',
      '# Documentation Index\n\n| path | summary | type | status | review_trigger |\n|------|---------|------|--------|----------------|\n| a.md | s | doc | current | x |\nbroken trailing line\n',
    ],
    [
      'broken multiline row splitting the table',
      '# Documentation Index\n\n| path | summary | type | status | review_trigger |\n|------|---------|------|--------|----------------|\n| a.md | line one\nline two | doc | current | x |\n| b.md | s | doc | current | x |\n',
    ],
    [
      'missing separator row beneath blackhole table header',
      '# Documentation Index\n\n| path | summary | type | status | review_trigger |\n| a.md | s | doc | current | x |\n',
    ],
  ])('records a skipped entry (not a note) for blackhole title and table header with damaged content: %s (#4032)', (_label, damaged) => {
    withTempDir('carry-writer-regen-damaged', (repoRoot) => {
      const indexPath = path.join(repoRoot, 'documentation/INDEX.md');
      fs.mkdirSync(path.dirname(indexPath), { recursive: true });
      fs.writeFileSync(indexPath, damaged);
      const carriedPaths: string[] = [];
      const skipped: Array<{ index: number; reason: string }> = [];

      const note = regenerateRootDocIndex(repoRoot, undefined, DEFAULT_ARCHIVE_RULE, carriedPaths, skipped);

      expect(carriedPaths).toEqual([]);
      expect(note).toBeNull();
      expect(skipped).toHaveLength(1);
      expect(skipped[0]!.index).toBe(-1);
      expect(skipped[0]!.reason).toContain('damaged');
      expect(fs.readFileSync(indexPath, 'utf-8')).toBe(damaged);
    });
  });

  test.skipIf(!supportsSymlinks())('refuses symlinked documentation/INDEX.md pointing into a protected tree', () => {
    withTempDir('carry-writer-regen-symlink', (repoRoot) => {
      fs.mkdirSync(path.join(repoRoot, 'documentation'));
      fs.mkdirSync(path.join(repoRoot, 'hooks'));
      fs.writeFileSync(path.join(repoRoot, 'hooks/INDEX.md'), 'keep\n');
      fs.symlinkSync('../hooks/INDEX.md', path.join(repoRoot, 'documentation/INDEX.md'));

      const carriedPaths: string[] = [];
      const skipped: Array<{ index: number; reason: string }> = [];
      regenerateRootDocIndex(repoRoot, undefined, DEFAULT_ARCHIVE_RULE, carriedPaths, skipped);

      expect(carriedPaths).toEqual([]);
      expect(skipped).toHaveLength(1);
      expect(skipped[0]!.index).toBe(-1);
      expect(skipped[0]!.reason).toContain('symlink');
      expect(fs.readFileSync(path.join(repoRoot, 'hooks/INDEX.md'), 'utf-8')).toBe('keep\n');
    });
  });

  test.skipIf(!supportsSymlinks())('refuses symlinked documentation/INDEX.md pointing to a directory outside repoRoot without throwing EISDIR', () => {
    withTempDir('carry-writer-regen-symlink-outside-dir', (outsideDir) => {
      withTempDir('carry-writer-regen-symlink-repo', (repoRoot) => {
        fs.mkdirSync(path.join(repoRoot, 'documentation'));
        fs.symlinkSync(outsideDir, path.join(repoRoot, 'documentation/INDEX.md'));

        const carriedPaths: string[] = [];
        const skipped: Array<{ index: number; reason: string }> = [];
        regenerateRootDocIndex(repoRoot, undefined, DEFAULT_ARCHIVE_RULE, carriedPaths, skipped);

        expect(carriedPaths).toEqual([]);
        expect(skipped).toHaveLength(1);
        expect(skipped[0]!.index).toBe(-1);
        expect(skipped[0]!.reason).toContain('symlink');
      });
    });
  });

  test.skipIf(!supportsSymlinks())('refuses symlinked documentation/INDEX.md pointing to a protected directory without throwing EISDIR', () => {
    withTempDir('carry-writer-regen-symlink-protected-dir', (repoRoot) => {
      fs.mkdirSync(path.join(repoRoot, 'documentation'));
      fs.mkdirSync(path.join(repoRoot, 'hooks'));
      fs.symlinkSync('../hooks', path.join(repoRoot, 'documentation/INDEX.md'));

      const carriedPaths: string[] = [];
      const skipped: Array<{ index: number; reason: string }> = [];
      regenerateRootDocIndex(repoRoot, undefined, DEFAULT_ARCHIVE_RULE, carriedPaths, skipped);

      expect(carriedPaths).toEqual([]);
      expect(skipped).toHaveLength(1);
      expect(skipped[0]!.index).toBe(-1);
      expect(skipped[0]!.reason).toContain('symlink');
    });
  });

  test('records a skipped entry with index -1 when documentation/INDEX.md is a directory', () => {
    withTempDir('carry-writer-regen-dir', (repoRoot) => {
      fs.mkdirSync(path.join(repoRoot, 'documentation/INDEX.md'), { recursive: true });

      const carriedPaths: string[] = [];
      const skipped: Array<{ index: number; reason: string }> = [];
      regenerateRootDocIndex(repoRoot, undefined, DEFAULT_ARCHIVE_RULE, carriedPaths, skipped);

      expect(carriedPaths).toEqual([]);
      expect(skipped).toHaveLength(1);
      expect(skipped[0]!.index).toBe(-1);
      expect(skipped[0]!.reason).toContain('read failed for target_path "documentation/INDEX.md"');
    });
  });
});

describe('executeCarryPlan', () => {
  test('writes chained entries targeting the same path once and skips root index regeneration when not triggered', () => {
    withTempDir('carry-writer-exec-dedup', (repoRoot) => {
      const archAbs = path.join(repoRoot, 'ARCHITECTURE.md');
      const planned: PlannedCarryEntry[] = [
        { index: 0, target_path: 'ARCHITECTURE.md', target_kind: 'append_row', targetAbs: archAbs },
        { index: 1, target_path: 'ARCHITECTURE.md', target_kind: 'append_row', targetAbs: archAbs },
      ];
      const pendingContent = new Map([[archAbs, '# ARCHITECTURE\n\n## Active Constraints\n- Second (ADR-002)\n- First (ADR-001)\n']]);

      const result = executeCarryPlan(planned, pendingContent, { repoRoot, archiveRule: DEFAULT_ARCHIVE_RULE });

      expect(result.skippedEntries).toEqual([]);
      expect(result.carriedPaths).toEqual(['ARCHITECTURE.md', 'ARCHITECTURE.md']);
      expect(fs.readFileSync(archAbs, 'utf-8')).toContain('(ADR-002)');
      expect(fs.existsSync(path.join(repoRoot, 'documentation/INDEX.md'))).toBe(false);
    });
  });

  test('triggers root documentation/INDEX.md regeneration once when a root documentation new_file succeeds', () => {
    withTempDir('carry-writer-exec-index', (repoRoot) => {
      const guideAbs = path.join(repoRoot, 'documentation/guide.md');
      const planned: PlannedCarryEntry[] = [
        { index: 0, target_path: 'documentation/guide.md', target_kind: 'new_file', targetAbs: guideAbs },
      ];
      const pendingContent = new Map([
        [guideAbs, '---\ntype: reference\nsummary: "Guide summary"\nstatus: current\nreview_trigger: "on file change"\n---\n# Guide\n'],
      ]);

      const result = executeCarryPlan(planned, pendingContent, { repoRoot, archiveRule: DEFAULT_ARCHIVE_RULE });

      expect(result.skippedEntries).toEqual([]);
      expect(result.carriedPaths).toEqual(['documentation/guide.md', 'documentation/INDEX.md']);
      expect(fs.readFileSync(path.join(repoRoot, 'documentation/INDEX.md'), 'utf-8')).toContain('guide.md');
    });
  });

  test('records entry-scoped write failures without aborting succeeding targets', () => {
    withTempDir('carry-writer-exec-partial', (repoRoot) => {
      fs.writeFileSync(path.join(repoRoot, 'documentation'), 'blocking file');
      const blockedAbs = path.join(repoRoot, 'documentation/plans/blocked.md');
      const archAbs = path.join(repoRoot, 'ARCHITECTURE.md');

      const planned: PlannedCarryEntry[] = [
        { index: 0, target_path: 'documentation/plans/blocked.md', target_kind: 'new_file', targetAbs: blockedAbs },
        { index: 1, target_path: 'ARCHITECTURE.md', target_kind: 'append_row', targetAbs: archAbs },
      ];
      const pendingContent = new Map([
        [blockedAbs, '# Blocked\n'],
        [archAbs, '# ARCHITECTURE\n'],
      ]);

      const result = executeCarryPlan(planned, pendingContent, { repoRoot, archiveRule: DEFAULT_ARCHIVE_RULE });

      expect(result.carriedPaths).toEqual(['ARCHITECTURE.md']);
      expect(result.skippedEntries).toHaveLength(1);
      expect(result.skippedEntries[0]!.index).toBe(0);
      expect(result.skippedEntries[0]!.reason).toContain('write failed for target_path "documentation/plans/blocked.md"');
      expect(fs.readFileSync(archAbs, 'utf-8')).toBe('# ARCHITECTURE\n');
    });
  });

  test('in a repo with plans/INDEX.md and reviews/INDEX.md, carrying a plan or review regenerates its folder index instead of root (#4047)', () => {
    withTempDir('carry-writer-exec-split', (repoRoot) => {
      const rootIndex = path.join(repoRoot, 'documentation/INDEX.md');
      const plansIndex = path.join(repoRoot, 'documentation/plans/INDEX.md');
      const reviewsIndex = path.join(repoRoot, 'documentation/reviews/INDEX.md');
      fs.mkdirSync(path.dirname(plansIndex), { recursive: true });
      fs.mkdirSync(path.dirname(reviewsIndex), { recursive: true });
      const initialRoot =
        '# Documentation Index\n\n| path | summary | type | status | review_trigger |\n|------|---------|------|--------|----------------|\n| plans/INDEX.md | Per-folder index of durable implementation plans | reference | current | on file change |\n| reviews/INDEX.md | Per-folder index of promoted PR review artifacts | reference | current | on file change |\n';
      fs.writeFileSync(rootIndex, initialRoot);
      fs.writeFileSync(
        plansIndex,
        '# Plans Index\n\n| path | summary | type | status | review_trigger |\n|------|---------|------|--------|----------------|\n',
      );
      fs.writeFileSync(
        reviewsIndex,
        '# Reviews Index\n\n| path | summary | type | status | review_trigger |\n|------|---------|------|--------|----------------|\n',
      );

      const planAbs = path.join(repoRoot, 'documentation/plans/plan-new.md');
      const reviewAbs = path.join(repoRoot, 'documentation/reviews/review-new.md');
      const planned: PlannedCarryEntry[] = [
        { index: 0, target_path: 'documentation/plans/plan-new.md', target_kind: 'new_file', targetAbs: planAbs },
        { index: 1, target_path: 'documentation/reviews/review-new.md', target_kind: 'new_file', targetAbs: reviewAbs },
      ];
      const pendingContent = new Map([
        [planAbs, '---\ntype: plan\nsummary: "New plan"\nstatus: archived\nreview_trigger: "on issue-close #1"\n---\n# Plan\n'],
        [reviewAbs, '---\ntype: review\nsummary: "New review"\nstatus: current\nreview_trigger: "on release"\n---\n# Review\n'],
      ]);

      const result = executeCarryPlan(planned, pendingContent, { repoRoot, archiveRule: DEFAULT_ARCHIVE_RULE });

      expect(result.skippedEntries).toEqual([]);
      expect(result.notes).toEqual([]);
      expect(result.carriedPaths).toEqual([
        'documentation/plans/plan-new.md',
        'documentation/reviews/review-new.md',
        'documentation/plans/INDEX.md',
        'documentation/reviews/INDEX.md',
      ]);
      expect(fs.readFileSync(plansIndex, 'utf-8')).toContain('| plan-new.md | New plan | plan | archived | on issue-close #1 |');
      expect(fs.readFileSync(reviewsIndex, 'utf-8')).toContain('| review-new.md | New review | review | current | on release |');
      expect(fs.readFileSync(rootIndex, 'utf-8')).toBe(initialRoot);
    });
  });

  test('in a generic consumer repo without plans/INDEX.md, carrying a plan regenerates root INDEX.md and creates no plans/INDEX.md (#4047)', () => {
    withTempDir('carry-writer-exec-consumer', (repoRoot) => {
      const planAbs = path.join(repoRoot, 'documentation/plans/plan-1.md');
      const planned: PlannedCarryEntry[] = [
        { index: 0, target_path: 'documentation/plans/plan-1.md', target_kind: 'new_file', targetAbs: planAbs },
      ];
      const pendingContent = new Map([
        [planAbs, '---\ntype: plan\nsummary: "Consumer plan"\nstatus: archived\nreview_trigger: "on issue-close #2"\n---\n# Plan\n'],
      ]);

      const result = executeCarryPlan(planned, pendingContent, { repoRoot, archiveRule: DEFAULT_ARCHIVE_RULE });

      expect(result.skippedEntries).toEqual([]);
      expect(result.carriedPaths).toEqual(['documentation/plans/plan-1.md', 'documentation/INDEX.md']);
      expect(fs.existsSync(path.join(repoRoot, 'documentation/plans/INDEX.md'))).toBe(false);
      expect(fs.readFileSync(path.join(repoRoot, 'documentation/INDEX.md'), 'utf-8')).toContain('| plans/plan-1.md |');
    });
  });

  test('a foreign plans/INDEX.md stays byte-identical and root documentation/INDEX.md retains and indexes plans/* rows on carry (#4047)', () => {
    withTempDir('carry-writer-exec-foreign-sub', (repoRoot) => {
      const rootIndex = path.join(repoRoot, 'documentation/INDEX.md');
      const plansIndex = path.join(repoRoot, 'documentation/plans/INDEX.md');
      const existingPlan = path.join(repoRoot, 'documentation/plans/plan-a.md');
      fs.mkdirSync(path.dirname(plansIndex), { recursive: true });
      const foreign = '# Custom Plans\n\n| File | Notes |\n|---|---|\n| [p](./plan-a.md) | note |\n';
      fs.writeFileSync(plansIndex, foreign);
      fs.writeFileSync(
        existingPlan,
        '---\ntype: plan\nsummary: "Existing Plan A"\nstatus: current\nreview_trigger: "on release"\n---\n# Plan A\n',
      );
      fs.writeFileSync(
        rootIndex,
        '# Documentation Index\n\n| path | summary | type | status | review_trigger |\n|------|---------|------|--------|----------------|\n| plans/plan-a.md | Existing Plan A | plan | current | on release |\n',
      );

      // 1. Carrying a new plan leaves foreign plans/INDEX.md untouched and writes both plans to root INDEX.md.
      const planBAbs = path.join(repoRoot, 'documentation/plans/plan-b.md');
      const planResult = executeCarryPlan(
        [{ index: 0, target_path: 'documentation/plans/plan-b.md', target_kind: 'new_file', targetAbs: planBAbs }],
        new Map([
          [planBAbs, '---\ntype: plan\nsummary: "New Plan B"\nstatus: current\nreview_trigger: "on release"\n---\n# Plan B\n'],
        ]),
        { repoRoot, archiveRule: DEFAULT_ARCHIVE_RULE },
      );

      expect(planResult.skippedEntries).toEqual([]);
      expect(planResult.notes).toEqual([]);
      expect(planResult.carriedPaths).toEqual(['documentation/plans/plan-b.md', 'documentation/INDEX.md']);
      expect(fs.readFileSync(plansIndex, 'utf-8')).toBe(foreign);
      const rootAfterPlan = fs.readFileSync(rootIndex, 'utf-8');
      expect(rootAfterPlan).toContain('| plans/plan-a.md | Existing Plan A | plan | current | on release |');
      expect(rootAfterPlan).toContain('| plans/plan-b.md | New Plan B | plan | current | on release |');

      // 2. Carrying an unrelated runbook keeps foreign plans/INDEX.md untouched and retains all plans/* rows in root INDEX.md.
      const runbookAbs = path.join(repoRoot, 'documentation/runbooks/r.md');
      const runbookResult = executeCarryPlan(
        [{ index: 0, target_path: 'documentation/runbooks/r.md', target_kind: 'new_file', targetAbs: runbookAbs }],
        new Map([
          [runbookAbs, '---\ntype: runbook\nsummary: "Runbook R"\nstatus: current\nreview_trigger: "on file change"\n---\n# Runbook R\n'],
        ]),
        { repoRoot, archiveRule: DEFAULT_ARCHIVE_RULE },
      );

      expect(runbookResult.skippedEntries).toEqual([]);
      expect(runbookResult.notes).toEqual([]);
      expect(runbookResult.carriedPaths).toEqual(['documentation/runbooks/r.md', 'documentation/INDEX.md']);
      expect(fs.readFileSync(plansIndex, 'utf-8')).toBe(foreign);
      const rootAfterRunbook = fs.readFileSync(rootIndex, 'utf-8');
      expect(rootAfterRunbook).toContain('| plans/plan-a.md | Existing Plan A | plan | current | on release |');
      expect(rootAfterRunbook).toContain('| plans/plan-b.md | New Plan B | plan | current | on release |');
      expect(rootAfterRunbook).toContain('| runbooks/r.md | Runbook R | runbook | current | on file change |');
    });
  });
});

describe('executeCarryPlan with a damaged per-folder index', () => {
  const HEADER = '| path | summary | type | status | review_trigger |\n|------|---------|------|--------|----------------|\n';
  const ROOT = `# Documentation Index\n\n${HEADER}| plans/INDEX.md | Per-folder index of durable implementation plans | reference | current | on file change |\n`;
  const doc = (type: string, summary: string): string =>
    `---\ntype: ${type}\nsummary: "${summary}"\nstatus: current\nreview_trigger: "on release"\n---\n# Doc\n`;

  test.each([
    ['conflict markers', `# Plans Index\n\n${HEADER}<<<<<<< HEAD\n| a.md | A | plan | current | on release |\n=======\n>>>>>>> main\n`],
    ['a hand-written line', `# Plans Index\n\n${HEADER}| a.md | A | plan | current | on release |\nHand-written note.\n`],
    ['only a hand-written line left', 'Hand-written note.\n'],
  ])('keeps plan rows out of the root index and records a skipped entry: %s', (_label, damaged) => {
    for (const carried of ['plans/plan-new.md', 'runbooks/r.md']) {
      withTempDir('carry-writer-damaged-sub', (repoRoot) => {
        const docs = path.join(repoRoot, 'documentation');
        fs.mkdirSync(path.join(docs, 'plans'), { recursive: true });
        fs.writeFileSync(path.join(docs, 'INDEX.md'), ROOT);
        fs.writeFileSync(path.join(docs, 'plans/INDEX.md'), damaged);
        fs.writeFileSync(path.join(docs, 'plans/a.md'), doc('plan', 'A'));

        const targetAbs = path.join(docs, carried);
        const result = executeCarryPlan(
          [{ index: 0, target_path: `documentation/${carried}`, target_kind: 'new_file', targetAbs }],
          new Map([[targetAbs, doc('plan', 'New')]]),
          { repoRoot, archiveRule: DEFAULT_ARCHIVE_RULE },
        );

        expect(result.skippedEntries).toHaveLength(1);
        expect(result.skippedEntries[0]!.reason).toContain('documentation/plans/INDEX.md is damaged');
        expect(result.notes).toEqual([]);
        expect(fs.readFileSync(path.join(docs, 'plans/INDEX.md'), 'utf-8')).toBe(damaged);
        const root = fs.readFileSync(path.join(docs, 'INDEX.md'), 'utf-8');
        expect(root).not.toContain('plans/a.md');
        expect(root).not.toContain('plans/plan-new.md');
      });
    }
  });
});
