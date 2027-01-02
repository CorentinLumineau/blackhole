import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import {
  activeSubfolderIndexes,
  buildSubfolderIndexRows,
  GENERATED_DOC_INDEX_PATHS,
  PLANS_DOC_INDEX_PATH,
  renderFullSubfolderIndexFile,
  renderSubfolderIndexFile,
  REVIEWS_DOC_INDEX_PATH,
  ROOT_DOC_INDEX_PATH,
  SUBFOLDER_DOC_INDEXES,
  subfolderIndexForRelPath,
  subfolderIndexSpecByRepoPath,
} from './doc-index-subfolders.ts';
import { supportsSymlinks, withTempDir } from './test-fixtures.ts';

const write = (dir: string, relPath: string, content: string): void => {
  const abs = path.join(dir, relPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
};

const docFm = (type: string, summary: string): string =>
  `---\ntype: ${type}\nsummary: ${JSON.stringify(summary)}\nstatus: current\nreview_trigger: "on release"\n---\n\n# Fixture\n`;

const GENERATED_TABLE_HEADER =
  '| path | summary | type | status | review_trigger |\n|------|---------|------|--------|----------------|\n';

describe('per-folder index constants and spec lookup', () => {
  test('exports canonical paths and resolves specs by repo path', () => {
    expect(ROOT_DOC_INDEX_PATH).toBe('documentation/INDEX.md');
    expect(PLANS_DOC_INDEX_PATH).toBe('documentation/plans/INDEX.md');
    expect(REVIEWS_DOC_INDEX_PATH).toBe('documentation/reviews/INDEX.md');
    expect(GENERATED_DOC_INDEX_PATHS).toEqual([
      'documentation/INDEX.md',
      'documentation/plans/INDEX.md',
      'documentation/reviews/INDEX.md',
    ]);
    expect(subfolderIndexSpecByRepoPath(PLANS_DOC_INDEX_PATH)?.folder).toBe('plans');
    expect(subfolderIndexSpecByRepoPath(REVIEWS_DOC_INDEX_PATH)?.folder).toBe('reviews');
    expect(subfolderIndexSpecByRepoPath(ROOT_DOC_INDEX_PATH)).toBeUndefined();
    expect(subfolderIndexSpecByRepoPath('documentation/audits/INDEX.md')).toBeUndefined();
  });
});

describe('activeSubfolderIndexes & subfolderIndexForRelPath (fail-closed generated check)', () => {
  test('returns empty when no per-folder INDEX.md exists', () => {
    withTempDir('doc-index-sub-none', (docsDir) => {
      write(docsDir, 'plans/plan-a.md', docFm('plan', 'Plan A'));
      expect(activeSubfolderIndexes(docsDir)).toEqual([]);
      expect(subfolderIndexForRelPath(docsDir, 'plans/plan-a.md')).toBeNull();
    });
  });

  test('activates plans/INDEX.md and reviews/INDEX.md when they have blackhole generated shape (empty or populated)', () => {
    withTempDir('doc-index-sub-active', (docsDir) => {
      write(docsDir, 'plans/INDEX.md', `# Plans Index\n\n${GENERATED_TABLE_HEADER}`);
      write(
        docsDir,
        'reviews/INDEX.md',
        `# Reviews Index\n\n${GENERATED_TABLE_HEADER}| r.md | Review | review | current | on release |\n`,
      );
      expect(activeSubfolderIndexes(docsDir).map((s) => s.folder)).toEqual(['plans', 'reviews']);
      expect(subfolderIndexForRelPath(docsDir, 'plans/plan-a.md')?.folder).toBe('plans');
      expect(subfolderIndexForRelPath(docsDir, 'reviews/review-a.md')?.folder).toBe('reviews');
      expect(subfolderIndexForRelPath(docsDir, 'audits/audit-a.md')).toBeNull();
    });
  });

  test.each([
    ['custom columns', '# Custom Plans\n\n| File | Notes |\n|---|---|\n| [p](./p.md) | note |\n'],
    [
      'capitalized foreign header',
      '# Plans\n\n| Path | Summary | Type | Status | Review trigger |\n|---|---|---|---|---|\n| p.md | s | plan | current | on release |\n',
    ],
    [
      'markdown link path cell under blackhole header',
      `# Plans Index\n\n${GENERATED_TABLE_HEADER}| [p.md](p.md) | s | plan | current | on release |\n`,
    ],
    [
      'extra prose beneath blackhole table',
      `# Plans Index\n\n${GENERATED_TABLE_HEADER}| p.md | s | plan | current | on release |\n\nHand-written notes.\n`,
    ],
    [
      'conflict markers inside blackhole table',
      `# Plans Index\n\n${GENERATED_TABLE_HEADER}| p.md | s | plan | current | on release |\n<<<<<<< HEAD\n`,
    ],
    ['empty file (no table header)', ''],
    ['title-only stub (no table header)', '# Plans\n\n'],
  ])('treats non-generated plans/INDEX.md as non-active: %s', (_label, content) => {
    withTempDir('doc-index-sub-foreign', (docsDir) => {
      write(docsDir, 'plans/INDEX.md', content);
      write(docsDir, 'plans/plan-a.md', docFm('plan', 'Plan A'));
      expect(activeSubfolderIndexes(docsDir)).toEqual([]);
      expect(subfolderIndexForRelPath(docsDir, 'plans/plan-a.md')).toBeNull();
    });
  });

  test.skipIf(!supportsSymlinks())('fails closed when plans/INDEX.md or plans/ directory is a symlink', () => {
    withTempDir('doc-index-sub-symlink-file', (docsDir) => {
      write(docsDir, 'real-index.md', `# Plans Index\n\n${GENERATED_TABLE_HEADER}`);
      fs.mkdirSync(path.join(docsDir, 'plans'), { recursive: true });
      fs.symlinkSync('../real-index.md', path.join(docsDir, 'plans/INDEX.md'));
      expect(activeSubfolderIndexes(docsDir)).toEqual([]);
      expect(subfolderIndexForRelPath(docsDir, 'plans/plan-a.md')).toBeNull();
    });

    withTempDir('doc-index-sub-symlink-dir', (docsDir) => {
      write(docsDir, 'real-plans/INDEX.md', `# Plans Index\n\n${GENERATED_TABLE_HEADER}`);
      fs.symlinkSync('real-plans', path.join(docsDir, 'plans'));
      expect(activeSubfolderIndexes(docsDir)).toEqual([]);
    });
  });

  test('fails closed when plans/INDEX.md is a directory', () => {
    withTempDir('doc-index-sub-dir', (docsDir) => {
      fs.mkdirSync(path.join(docsDir, 'plans/INDEX.md'), { recursive: true });
      expect(activeSubfolderIndexes(docsDir)).toEqual([]);
    });
  });
});

describe('buildSubfolderIndexRows, renderFullSubfolderIndexFile & renderSubfolderIndexFile', () => {
  test('builds sorted folder-relative rows, excludes INDEX.md and archived docs, and honours custom archive rules', () => {
    withTempDir('doc-index-sub-rows', (docsDir) => {
      write(docsDir, 'plans/INDEX.md', `# Plans Index\n\n${GENERATED_TABLE_HEADER}`);
      write(docsDir, 'plans/z.md', docFm('plan', 'Plan Z'));
      write(docsDir, 'plans/a.md', docFm('plan', 'Plan A'));
      write(docsDir, 'plans/_archive/old.md', docFm('plan', 'Old'));
      write(docsDir, 'plans/_old/custom.md', docFm('plan', 'Custom'));

      expect(buildSubfolderIndexRows(docsDir, 'plans').map((r) => r.path)).toEqual(['_old/custom.md', 'a.md', 'z.md']);
      expect(buildSubfolderIndexRows(docsDir, 'plans', { segment: '_old', legacy_prefixes: [] }).map((r) => r.path)).toEqual([
        '_archive/old.md',
        'a.md',
        'z.md',
      ]);
      expect(buildSubfolderIndexRows(docsDir, 'missing')).toEqual([]);
    });
  });

  test('renderFullSubfolderIndexFile emits header + separator + sorted rows without a heading block', () => {
    withTempDir('doc-index-sub-full', (docsDir) => {
      write(docsDir, 'reviews/r-1.md', docFm('review', 'Review 1'));
      expect(renderFullSubfolderIndexFile(docsDir, 'reviews')).toBe(
        `${GENERATED_TABLE_HEADER}| r-1.md | Review 1 | review | current | on release |\n`,
      );
    });
  });

  test('renderSubfolderIndexFile uses defaultTitle when absent and preserves custom leading heading when present', () => {
    withTempDir('doc-index-sub-render', (docsDir) => {
      write(docsDir, 'plans/p-1.md', docFm('plan', 'Plan 1'));
      const plansSpec = SUBFOLDER_DOC_INDEXES[0]!;
      const fresh = renderSubfolderIndexFile(null, docsDir, plansSpec);
      expect(fresh).toBe(`# Plans Index\n\n${GENERATED_TABLE_HEADER}| p-1.md | Plan 1 | plan | current | on release |\n`);

      const custom = renderSubfolderIndexFile(`# Custom Plans Heading\n\n${GENERATED_TABLE_HEADER}`, docsDir, plansSpec);
      expect(custom).toBe(`# Custom Plans Heading\n\n${GENERATED_TABLE_HEADER}| p-1.md | Plan 1 | plan | current | on release |\n`);
    });
  });
});
