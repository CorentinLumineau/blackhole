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

  test('ownRootIndex never creates a root index and never rewrites one blackhole could regenerate', () => {
    for (const existing of [null, '# Documentation Index\n\n']) {
      withTempDir('carry-writer-exec-own-index', (repoRoot) => {
        const indexAbs = path.join(repoRoot, 'documentation/INDEX.md');
        if (existing !== null) {
          fs.mkdirSync(path.dirname(indexAbs), { recursive: true });
          fs.writeFileSync(indexAbs, existing);
        }
        const guideAbs = path.join(repoRoot, 'documentation/guide.md');
        const planned: PlannedCarryEntry[] = [{ index: 0, target_path: 'documentation/guide.md', target_kind: 'new_file', targetAbs: guideAbs }];

        const result = executeCarryPlan(planned, new Map([[guideAbs, '# Guide\n']]), { repoRoot, archiveRule: DEFAULT_ARCHIVE_RULE, ownRootIndex: true });

        expect(result).toEqual({ carriedPaths: ['documentation/guide.md'], skippedEntries: [], notes: [] });
        expect(fs.existsSync(indexAbs) ? fs.readFileSync(indexAbs, 'utf-8') : null).toBe(existing);
      });
    }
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
});
