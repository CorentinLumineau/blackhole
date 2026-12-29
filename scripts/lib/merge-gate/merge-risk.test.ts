import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { root } from '../build/paths.ts';
import { makeTempDir } from '../fs.ts';
import {
  classifyMergeRisk,
  filesFromNameStatus,
  filesWithoutPatch,
  isBlackholeCampaignBranch,
  isDocPath,
  isTestPath,
  NEEDS_CHEF_COMMENT_PREFIX,
  parseMergeRiskSnapshot,
  patchesFromUnifiedDiff,
  type ChangedFile,
} from './merge-risk.ts';

const file = (p: string, status = 'M'): ChangedFile => ({ path: p, status });

describe('classifyMergeRisk', () => {
  test('a docs-and-scripts PR is low-risk and automergeable on a campaign branch', () => {
    const verdict = classifyMergeRisk({
      files: [file('src/references/merge-gate.md'), file('scripts/lib/merge-gate/merge-risk.ts')],
      headRef: 'blackhole/issue-42',
    });
    expect(verdict).toMatchObject({ low_risk: true, own_pr: true, automerge: true, reasons: [] });
  });

  test('each high-risk category refuses automerge', () => {
    const cases: Array<{ path: string; category: string }> = [
      { path: 'src/auth/login.ts', category: 'auth-login' },
      { path: 'apps/web/oauth.ts', category: 'auth-login' },
      { path: '.env', category: 'secrets-env' },
      { path: '.env.production', category: 'secrets-env' },
      { path: 'config/secrets.json', category: 'secrets-env' },
      { path: 'tls/server.pem', category: 'secrets-env' },
      { path: 'config/prod-database.yml', category: 'prod-db' },
      { path: 'db/migrations/001_init.sql', category: 'migrations' },
      { path: 'prisma/migrations/20240101_add_users/migration.sql', category: 'migrations' },
      { path: '.github/workflows/ci.yml', category: 'github-workflows' },
      { path: '.releaserc.json', category: 'release-tag' },
      { path: 'release-please-config.json', category: 'release-tag' },
      { path: 'semantic-release.config.js', category: 'release-tag' },
    ];
    for (const { path: p, category } of cases) {
      const verdict = classifyMergeRisk({ files: [file(p)], headRef: 'blackhole/issue-1' });
      expect(verdict.automerge, p).toBe(false);
      expect(verdict.low_risk, p).toBe(false);
      expect(verdict.reasons.map((r) => r.category), p).toContain(category);
      expect(verdict.reasons.find((r) => r.category === category)?.paths, p).toContain(p);
    }
  });

  test.each([
    ['tls/server.key', 'M', 'secrets-env'],
    ['certs/client.p12', 'M', 'secrets-env'],
    ['certs/client.pfx', 'M', 'secrets-env'],
    ['home/.ssh/config', 'M', 'secrets-env'],
    ['home/.aws/credentials', 'M', 'secrets-env'],
    ['src/jwt-verify.ts', 'M', 'auth-login'],
    ['.github/workflows/release.yaml', 'M', 'github-workflows'],
    ['.github/workflows/reusable/build.yml', 'M', 'github-workflows'],
    ['.github/actions/green-tree/action.yml', 'M', 'github-workflows'],
    ['.github/actions/green-tree/check.sh', 'D', 'github-workflows'],
    ['users.csv', 'D', 'deletes-data'],
    ['reports/export.sql', 'D', 'deletes-data'],
  ])('#2941 the documented hold on %s (%s) is %s', (p, status, category) => {
    const verdict = classifyMergeRisk({ files: [file(p, status)], headRef: 'blackhole/issue-1' });
    expect(verdict.automerge).toBe(false);
    expect(verdict.reasons.map((r) => r.category)).toContain(category);
  });

  test('deleting a data file is deletes-data; deleting source is not', () => {
    const data = classifyMergeRisk({
      files: [{ path: 'data/users.csv', status: 'D' }],
      headRef: 'blackhole/issue-1',
    });
    expect(data.reasons.map((r) => r.category)).toContain('deletes-data');
    expect(classifyMergeRisk({ files: [{ path: 'src/foo.ts', status: 'D' }], headRef: 'blackhole/issue-1' }).low_risk).toBe(true);
  });

  test('destructive SQL in a non-test patch is deletes-data; the same SQL in a test is not', () => {
    const prod = classifyMergeRisk({
      files: [file('src/cleanup.ts')],
      patches: [{ path: 'src/cleanup.ts', patch: '+ DELETE FROM users WHERE stale' }],
      headRef: 'blackhole/issue-1',
    });
    expect(prod.reasons.map((r) => r.category)).toContain('deletes-data');
    const testFile = classifyMergeRisk({
      files: [file('src/cleanup.test.ts')],
      patches: [{ path: 'src/cleanup.test.ts', patch: '+ DELETE FROM users WHERE stale' }],
      headRef: 'blackhole/issue-1',
    });
    expect(testFile.low_risk).toBe(true);
  });

  test('DROP TABLE and TRUNCATE classify as deletes-data', () => {
    for (const sql of ['DROP TABLE accounts', 'TRUNCATE TABLE sessions', 'DROP DATABASE app']) {
      const verdict = classifyMergeRisk({
        files: [file('ops/reset.sql')],
        patches: [{ path: 'ops/reset.sql', patch: `+ ${sql}` }],
        headRef: 'blackhole/issue-1',
      });
      expect(verdict.reasons.map((r) => r.category), sql).toContain('deletes-data');
    }
  });

  test('a package.json version bump is release/tag tooling', () => {
    const verdict = classifyMergeRisk({
      files: [file('package.json')],
      patches: [{ path: 'package.json', patch: '-  "version": "0.23.0"\n+  "version": "0.24.0"\n' }],
      headRef: 'blackhole/issue-1',
    });
    expect(verdict.reasons.map((r) => r.category)).toContain('release-tag');
  });

  describe('version bump model', () => {
    const versionOnly = {
      files: [file('package.json')],
      patches: [{ path: 'package.json', patch: '-  "version": "0.23.0"\n+  "version": "0.24.0"\n' }],
      headRef: 'blackhole/issue-1',
    };
    const categories = (versionBump?: 'per-pr' | 'at-cut', input = versionOnly) =>
      classifyMergeRisk({ ...input, ...(versionBump ? { versionBump } : {}) }).reasons.map((r) => r.category);

    test('a version-only patch is held under at-cut and under no model', () => {
      expect(categories('at-cut')).toEqual(['release-tag']);
      expect(categories()).toEqual(['release-tag']);
    });

    test('a version-only patch is routine under per-pr', () => {
      const verdict = classifyMergeRisk({ ...versionOnly, versionBump: 'per-pr' });
      expect(verdict.reasons).toEqual([]);
      expect(verdict.automerge).toBe(true);
    });

    test('a diff without a version change classifies identically under both models', () => {
      const noVersion = {
        files: [file('package.json'), file('src/foo.ts')],
        patches: [{ path: 'package.json', patch: '-  "left-pad": "1.0.0"\n+  "left-pad": "1.1.0"\n' }],
        headRef: 'blackhole/issue-1',
      };
      expect(classifyMergeRisk({ ...noVersion, versionBump: 'per-pr' })).toEqual(classifyMergeRisk({ ...noVersion, versionBump: 'at-cut' }));
    });

    test('release tooling paths stay release-tag under per-pr', () => {
      for (const p of ['.releaserc.json', 'release-please-config.json', 'semantic-release.config.js']) {
        expect(categories('per-pr', { files: [file(p)], patches: [], headRef: 'blackhole/issue-1' }), p).toEqual(['release-tag']);
      }
    });
  });

  test('blackhole-specific release paths are not release-tag without holdPaths', () => {
    for (const p of [
      'scripts/release.ts',
      'scripts/release-cadence.ts',
      'scripts/lib/release-cadence.ts',
      '.github/releases/v1.0.0.md',
      '.claude/skills/git-create-release/SKILL.md',
      '.claude/skills/prj-create-release/SKILL.md',
    ]) {
      const verdict = classifyMergeRisk({ files: [file(p)], headRef: 'blackhole/issue-1' });
      expect(verdict.reasons, p).toEqual([]);
      expect(verdict.automerge, p).toBe(true);
    }
  });

  describe('holdPaths', () => {
    for (const versionBump of ['at-cut', 'per-pr'] as const) {
      test(`matches exact path, trailing-/ prefix, glob, and renamed previousPath under ${versionBump}`, () => {
        const holdPaths = ['scripts/release.ts', '.github/releases/', 'ops/*.sh'];
        for (const p of ['scripts/release.ts', '.github/releases/v1.0.0.md', 'ops/publish.sh']) {
          const verdict = classifyMergeRisk({ files: [file(p)], headRef: 'blackhole/issue-1', versionBump, holdPaths });
          expect(verdict.automerge, p).toBe(false);
          expect(verdict.reasons, p).toEqual([{ category: 'release-tag', paths: [p] }]);
        }
        const renamed = classifyMergeRisk({
          files: [{ path: 'docs/notes.md', status: 'R', previousPath: '.github/releases/v1.0.0.md' }],
          headRef: 'blackhole/issue-1',
          versionBump,
          holdPaths,
        });
        expect(renamed.reasons).toEqual([{ category: 'release-tag', paths: ['.github/releases/v1.0.0.md'] }]);
        const untouched = classifyMergeRisk({ files: [file('src/app.ts')], headRef: 'blackhole/issue-1', versionBump, holdPaths });
        expect(untouched.automerge).toBe(true);
      });
    }
  });

  test('a renamed high-risk path still classifies against both names', () => {
    const verdict = classifyMergeRisk({
      files: [{ path: 'src/login.ts', status: 'R', previousPath: 'src/auth/session.ts' }],
      headRef: 'blackhole/issue-1',
    });
    expect(verdict.low_risk).toBe(false);
    const paths = verdict.reasons.flatMap((r) => r.paths);
    expect(paths).toContain('src/login.ts');
    expect(paths).toContain('src/auth/session.ts');
  });

  test('a non-campaign head is not automerge even when the diff is low-risk', () => {
    const verdict = classifyMergeRisk({
      files: [file('README.md')],
      headRef: 'cursor/low-risk-squash-merge-0dba',
    });
    expect(verdict).toMatchObject({ low_risk: true, own_pr: false, automerge: false });
    expect(verdict.comment).toContain(NEEDS_CHEF_COMMENT_PREFIX);
    expect(verdict.comment).toContain('not a blackhole campaign PR');
  });

  test('a head in a fork is a hold even on a lane-shaped branch', () => {
    const input = { files: [file('README.md')], headRef: 'blackhole/issue-9' };
    const verdict = classifyMergeRisk({ ...input, headIsFork: true });
    expect(verdict).toMatchObject({ low_risk: true, own_pr: false, automerge: false });
    expect(verdict.comment).toContain('its head branch is in a fork');
    expect(classifyMergeRisk({ ...input, headIsFork: false }).automerge).toBe(true);
  });

  test('an omitted head ref is treated as a campaign PR', () => {
    expect(classifyMergeRisk({ files: [file('README.md')] }).own_pr).toBe(true);
    expect(classifyMergeRisk({ files: [file('README.md')] }).automerge).toBe(true);
  });

  test('the needs-chef comment lists every firing category', () => {
    const verdict = classifyMergeRisk({
      files: [file('.github/workflows/ci.yml'), file('db/migrations/002.sql')],
      headRef: 'blackhole/issue-9',
    });
    expect(verdict.comment.startsWith(NEEDS_CHEF_COMMENT_PREFIX)).toBe(true);
    expect(verdict.comment).toContain('.github/workflows');
    expect(verdict.comment).toContain('migrations');
    expect(verdict.comment).toContain('Chef (the owner)');
  });
});

describe('deletes-data keyword scan scope', () => {
  const classify = (p: string, patch: string) =>
    classifyMergeRisk({ files: [file(p)], patches: [{ path: p, patch }], headRef: 'blackhole/issue-1' });
  const cats = (p: string, patch: string) => classify(p, patch).reasons.map((r) => r.category);

  test('docs-only diff mentioning DROP TABLE is low risk and automerges', () => {
    const v = classify('documentation/merge-gate.md', '+ DROP TABLE accounts');
    expect(v.reasons).toEqual([]);
    expect(v.automerge).toBe(true);
  });
  test('test file mentioning DELETE FROM is not deletes-data', () => {
    expect(cats('scripts/lib/foo.test.ts', '+ DELETE FROM users')).not.toContain('deletes-data');
  });
  test("the matcher's own source quoting the keywords is not deletes-data", () => {
    expect(cats('scripts/lib/merge-gate/merge-risk.ts', '+ DELETE FROM')).not.toContain('deletes-data');
  });
  test('migration and .sql files with destructive SQL still raise deletes-data', () => {
    expect(cats('db/migrations/001.sql', '+ DROP TABLE t')).toContain('deletes-data');
    expect(cats('ops/reset.sql', '+ DROP TABLE t')).toContain('deletes-data');
  });
  test('a .sql file under a test or docs directory still raises deletes-data', () => {
    expect(cats('tests/seed.sql', '+ DROP TABLE t')).toContain('deletes-data');
    expect(cats('documentation/example.sql', '+ TRUNCATE TABLE t')).toContain('deletes-data');
  });
  test('generated copies of the matcher and of docs are exempt too', () => {
    const kw = '+ DELETE FROM x; DROP TABLE y';
    expect(cats('plugins/blackhole-claude/scripts/lib/merge-gate/merge-risk.ts', kw)).not.toContain('deletes-data');
    expect(cats('.claude/skills/blackhole/references/merge-gate.md', kw)).not.toContain('deletes-data');
    expect(cats('src/guide.md', kw)).not.toContain('deletes-data');
    expect(cats('packages/x/docs/a.md', kw)).not.toContain('deletes-data');
    expect(cats('NOTES.mdx', kw)).not.toContain('deletes-data');
  });
  test('a .dump under a test directory still raises deletes-data', () => {
    expect(cats('tests/data.dump', '+ DROP TABLE t')).toContain('deletes-data');
  });
  test('shell and prose uses of the word truncate are not deletes-data (#1348)', () => {
    const lines = [
      "+ for (const name of ['cp', 'mv', 'install', 'ln', 'truncate', 'dd', 'rsync']) {",
      "+ if (name === 'truncate') return plain(truncateTargets(args));",
      '+ * sed, dd, truncate, …) keeps the outside-assigned-worktree block.',
      '+`install -d/-D`, `sed -i`, `dd`, `truncate`, a `mv` whose source is outside…',
      '+ truncate -s 0 file.log',
      '+ const truncate = (s) => s.slice(0, 10);',
    ];
    for (const line of lines) {
      expect(cats('scripts/lib/hooks/guard.ts', line)).not.toContain('deletes-data');
    }
  });
  test('truncate statements and TRUNCATE TABLE raise deletes-data in code, .sql and migrations', () => {
    const lines = [
      '+ TRUNCATE TABLE sessions',
      '+ truncate table sessions',
      '+ TRUNCATE sessions;',
      '+ TRUNCATE users, sessions;',
      '+ TRUNCATE "public"."users";',
      '+TRUNCATE sessions',
      '+ DROP TABLE t;  TRUNCATE sessions;',
      '+ await db.exec(`TRUNCATE TABLE sessions`);',
      '+ TRUNCATE users CASCADE;',
      '+ TRUNCATE users RESTART IDENTITY CASCADE;',
      '+ TRUNCATE a, b CASCADE;',
      '+ TRUNCATE users -- wipe',
      '+ TRUNCATE users /* wipe */;',
      '+ IF x THEN TRUNCATE foo; END IF;',
      "+ EXECUTE 'TRUNCATE users';",
      '+ db.query(`TRUNCATE ${t}`)',
      '+ db.query("TRUNCATE users")',
      '+ psql -c "TRUNCATE users"',
      '+ TRUNCATE $1;',
      '+ TRUNCATE :t;',
      '+ TRUNCATE ONLY users;',
      '+ TRUNCATE `users`;',
      '+ TRUNCATE [dbo].[users];',
    ];
    for (const p of ['src/cleanup.ts', 'ops/reset.sql', 'db/migrations/002.sql']) {
      for (const line of lines) expect(cats(p, line)).toContain('deletes-data');
    }
  });
  test('residual: prose that follows the word truncate with a name still raises (conservative)', () => {
    expect(cats('src/notes.ts', '+ truncate logs')).toContain('deletes-data');
  });
  test('production code with DELETE FROM still raises deletes-data', () => {
    expect(cats('src/cleanup.ts', '+ DELETE FROM users')).toContain('deletes-data');
  });
});

describe('isDocPath', () => {
  test('matches documentation and docs markdown, not code', () => {
    expect(isDocPath('documentation/x.md')).toBe(true);
    expect(isDocPath('docs/guide/a.mdx')).toBe(true);
    expect(isDocPath('README.md')).toBe(true);
    expect(isDocPath('src/a.ts')).toBe(false);
    expect(isDocPath('documentation/example.sql')).toBe(false);
    expect(isDocPath('src/guide.md')).toBe(true);
    expect(isDocPath('packages/x/docs/a.md')).toBe(true);
    expect(isDocPath('NOTES.mdx')).toBe(true);
  });
});

describe('isBlackholeCampaignBranch', () => {
  test('matches blackhole/issue-N including origin/ and refs/heads/ prefixes', () => {
    expect(isBlackholeCampaignBranch('blackhole/issue-12')).toBe(true);
    expect(isBlackholeCampaignBranch('origin/blackhole/issue-12')).toBe(true);
    expect(isBlackholeCampaignBranch('refs/heads/blackhole/issue-12')).toBe(true);
    expect(isBlackholeCampaignBranch('blackhole/issue-1239-cd-tracking')).toBe(true);
    expect(isBlackholeCampaignBranch('blackhole/issue-12-')).toBe(false);
    expect(isBlackholeCampaignBranch('claude/issue-12-fix')).toBe(true);
    expect(isBlackholeCampaignBranch('antigravity/issue-12')).toBe(true);
    expect(isBlackholeCampaignBranch('cursor/foo')).toBe(false);
    expect(isBlackholeCampaignBranch(null)).toBe(true);
  });
});

describe('filesFromNameStatus / patchesFromUnifiedDiff', () => {
  test('parses git name-status including renames, copies, and CRLF line endings', () => {
    const files = filesFromNameStatus(
      'M\tsrc/foo.ts\r\nA\t.github/workflows/ci.yml\r\nD\tdata/old.csv\nT\tscripts/link.sh\nU\tconflict.ts\nX\tunknown.ts\nB\tbroken.ts\nR100\told.ts\tnew.ts\nC100\tsrc/a.ts\tsrc/b.ts\nR\ta.ts\tb.ts\n',
    );
    expect(files).toEqual([
      { path: 'src/foo.ts', status: 'M' },
      { path: '.github/workflows/ci.yml', status: 'A' },
      { path: 'data/old.csv', status: 'D' },
      { path: 'scripts/link.sh', status: 'T' },
      { path: 'conflict.ts', status: 'U' },
      { path: 'unknown.ts', status: 'X' },
      { path: 'broken.ts', status: 'B' },
      { path: 'new.ts', status: 'R', previousPath: 'old.ts' },
      { path: 'src/b.ts', status: 'C', previousPath: 'src/a.ts' },
      { path: 'b.ts', status: 'R', previousPath: 'a.ts' },
    ]);
  });

  test('preserves filenames containing spaces', () => {
    const files = filesFromNameStatus(
      'M\tdocs/my guide.md\nR100\tsrc/old file.ts\tsrc/new file.ts\n',
    );
    expect(files).toEqual([
      { path: 'docs/my guide.md', status: 'M' },
      { path: 'src/new file.ts', status: 'R', previousPath: 'src/old file.ts' },
    ]);
  });

  test('throws with line number on malformed non-empty name-status lines', () => {
    expect(() => filesFromNameStatus('src/foo.ts\n')).toThrow(/line 1/);
    expect(() => filesFromNameStatus('M\tsrc/ok.ts\n.github/workflows/ci.yml\n')).toThrow(/line 2/);
    expect(() => filesFromNameStatus('Z\tsrc/foo.ts\n')).toThrow(/line 1/);
    expect(() => filesFromNameStatus('R100x\told.ts\tnew.ts\n')).toThrow(/line 1/);
    expect(() => filesFromNameStatus('R100\told.ts\n')).toThrow(/line 1/);
    expect(() => filesFromNameStatus('C100\told.ts\t\n')).toThrow(/line 1/);
    expect(() => filesFromNameStatus('M\ta.ts\tb.ts\n')).toThrow(/line 1/);
    expect(() => filesFromNameStatus('M\t\n')).toThrow(/line 1/);
    expect(() => filesFromNameStatus('A\t   \n')).toThrow(/line 1/);
  });

  test('splits a unified diff on diff --git headers', () => {
    const patches = patchesFromUnifiedDiff(
      'diff --git a/src/a.ts b/src/a.ts\n+ ok\ndiff --git a/db/x.sql b/db/x.sql\n+ DELETE FROM t\n',
    );
    expect(patches).toHaveLength(2);
    expect(patches[1].path).toBe('db/x.sql');
    expect(patches[1].patch).toContain('DELETE FROM');
  });

  test('reads the paths git quotes, in the list and in the diff', () => {
    expect(filesFromNameStatus('D\t"data/caf\\303\\251.sql"\nR100\t"a \\"b\\".ts"\t"tab\\there.ts"\n')).toEqual([
      { path: 'data/café.sql', status: 'D' },
      { path: 'tab\there.ts', status: 'R', previousPath: 'a "b".ts' },
    ]);
    expect(patchesFromUnifiedDiff('diff --git "a/data/caf\\303\\251.sql" "b/data/caf\\303\\251.sql"\n-x\n').map((p) => p.path)).toEqual(['data/café.sql']);
  });

  test('reads a header whose path holds " b/", and both sides of a rename', () => {
    const [same, moved] = patchesFromUnifiedDiff('diff --git a/x b/y.ts b/x b/y.ts\n+1\ndiff --git a/old b/a.ts b/new b/a.ts\nsimilarity index 90%\nrename from old b/a.ts\nrename to new b/a.ts\n');
    expect(same).toMatchObject({ path: 'x b/y.ts' });
    expect(moved).toMatchObject({ path: 'new b/a.ts', previousPath: 'old b/a.ts' });
  });

  test('a file is covered only when each hunk holds the lines its header announces', () => {
    const isCut = (...lines: string[]) =>
      filesWithoutPatch([{ path: 'a.ts', status: 'M' }], patchesFromUnifiedDiff(['diff --git a/a.ts b/a.ts', ...lines].join('\n'))).length > 0;
    const hunk = ['--- a/a.ts', '+++ b/a.ts', '@@ -1,3 +1,3 @@ fn', ' one', '-two', '+TWO', ' three'];
    expect(isCut(...hunk)).toBe(false);
    expect(isCut(...hunk, '\\ No newline at end of file', '@@ -9 +9,0 @@', '-- nine', '')).toBe(false);
    expect(isCut('@@ -1,2 +1,2 @@', '-two', '\\ No newline at end of file', '+TWO', '', '')).toBe(false);
    for (let kept = 1; kept < hunk.length; kept++) {
      expect(isCut(...hunk.slice(0, kept))).toBe(true);
      expect(isCut(...hunk.slice(0, kept), '')).toBe(true);
    }
    expect(isCut('@@ -1,3 +1,3 @@', ' one', 'error: connection reset')).toBe(true);
    expect(isCut('@@ -1,3 +1,3 @@', ' one', '@@ -9 +9 @@', '-nine', '+NINE')).toBe(true);
    for (const header of ['@', '@@ -1,3', '@@ -1,3 +1,3']) expect(isCut(...hunk, header)).toBe(true);
  });

  test('a file replaced by another type has two sections, and both must be whole', () => {
    const missing = (text: string) => filesWithoutPatch([{ path: 'a.ts', status: 'T' }], patchesFromUnifiedDiff(text));
    const gone = 'diff --git a/a.ts b/a.ts\ndeleted file mode 120000\n--- a/a.ts\n+++ /dev/null\n@@ -1 +0,0 @@\n-b.ts\n\\ No newline at end of file\n';
    const added = 'diff --git a/a.ts b/a.ts\nnew file mode 100644\n--- /dev/null\n+++ b/a.ts\n@@ -0,0 +1,2 @@\n+one\n';
    expect(missing(`${gone}${added}+two\n`)).toEqual([]);
    expect(missing(gone + added)).toEqual(['a.ts']);
    for (const half of [gone, `${added}+two\n`, `${gone}diff --git a/a.t`]) expect(missing(half)).toEqual(['a.ts']);
    expect(filesWithoutPatch([{ path: 'a.ts', status: 'M' }], patchesFromUnifiedDiff(gone))).toEqual(['a.ts']);
    expect(filesWithoutPatch([{ path: 'a.ts', status: 'D' }], patchesFromUnifiedDiff(gone))).toEqual([]);
    expect(filesWithoutPatch([{ path: 'a.ts', status: 'T' }], [{ path: 'a.ts', patch: '@@ -1 +1 @@\n-b.ts\n+one' }])).toEqual([]);
  });

  test('a section without a hunk is whole only when it ends where git ends one', () => {
    const isCut = (...lines: string[]) =>
      filesWithoutPatch([{ path: 'a.ts', status: 'M' }], patchesFromUnifiedDiff(['diff --git a/a.ts b/a.ts', ...lines].join('\n'))).length > 0;
    const moved = ['rename from old.ts', 'rename to a.ts'];
    for (const whole of [
      ['old mode 100644', 'new mode 100755'],
      ['new file mode 100644', 'index 0000000..e69de29'],
      ['new file mode 100644', `index ${'0'.repeat(40)}..e69de29bb2d1d6434b8b29ae775ad8c2e48c5391`],
      ['index 1..2 100644', 'Binary files a/a.ts and b/a.ts differ'],
      ['index 1..2 100644', 'GIT binary patch', 'literal 1', 'Ic${NkU|;|M00aO5'],
      ['similarity index 100%', ...moved],
    ]) expect(isCut(...whole)).toBe(false);
    for (const cut of [
      ['inde'],
      ['deleted fi'],
      ['old mode 100644', 'new mode 1007'],
      ['index e69de29..cc1f647 100644'],
      ['new file mode 100644', 'index 0000000..0'],
      ['index 1..2 100644', '--'],
      ['index 1..2 100644', '--- a/a.ts', '+++ '],
      ['index 1..2 100644', 'Binary files a/a.ts and'],
      ['similarity index 90%', ...moved],
    ]) expect(isCut(...cut)).toBe(true);
  });

  test('a headerless blob is one patch so a raw SQL snippet still classifies', () => {
    expect(patchesFromUnifiedDiff('DELETE FROM t').map((p) => p.path)).toEqual(['(patch)']);
  });
});

describe('parseMergeRiskSnapshot', () => {
  test('rejects a snapshot with no files array', () => {
    expect(() => parseMergeRiskSnapshot({ description: 'x' })).toThrow('files must be an array');
    expect(() => parseMergeRiskSnapshot(null)).toThrow('must be an object');
  });

  test.each([['removed', 'D'], ['deleted', 'D'], ['added', 'A'], ['modified', 'M'], ['changed', 'M'], ['renamed', 'R'], ['copied', 'C'], ['R100', 'R'], ['T', 'T']])('reads the status %s as %s', (status, letter) => {
    expect(parseMergeRiskSnapshot({ files: [{ path: 'a', status, previousPath: 'b' }] }).files).toEqual([{ path: 'a', status: letter, previousPath: 'b' }]);
  });

  test.each(['gone', '', 'DELETE', 'constructor'])('refuses the unknown status %j', (status) => {
    expect(() => parseMergeRiskSnapshot({ files: [{ path: 'a', status }] })).toThrow(`files[0] has an unknown status ${JSON.stringify(status)}`);
  });

  test('a deleted data file is held whichever word the forge uses', () => {
    const { files } = parseMergeRiskSnapshot({ files: [{ path: 'db/users.sql', status: 'removed' }] });
    expect(classifyMergeRisk({ files }).reasons.map((r) => r.category)).toEqual(['deletes-data']);
  });

  test('allows omitted headRef and headIsFork and preserves valid values', () => {
    expect(parseMergeRiskSnapshot({ files: [{ path: 'src/a.ts', status: 'M' }] })).toEqual({
      files: [{ path: 'src/a.ts', status: 'M' }],
      patches: undefined,
      headRef: undefined,
      headIsFork: undefined,
    });
    expect(
      parseMergeRiskSnapshot({
        files: [{ path: 'src/a.ts', status: 'M' }],
        headRef: 'blackhole/issue-1',
        headIsFork: false,
      }),
    ).toMatchObject({ headRef: 'blackhole/issue-1', headIsFork: false });
  });

  test.each([
    [null, 'merge-risk snapshot.headRef must be a string'],
    [123, 'merge-risk snapshot.headRef must be a string'],
    [true, 'merge-risk snapshot.headRef must be a string'],
    [{}, 'merge-risk snapshot.headRef must be a string'],
    [[], 'merge-risk snapshot.headRef must be a string'],
    ['', 'merge-risk snapshot.headRef must not be empty'],
  ])('rejects malformed headRef %j', (headRef, message) => {
    expect(() => parseMergeRiskSnapshot({ files: [{ path: 'src/a.ts', status: 'M' }], headRef })).toThrow(message);
  });

  test.each([['true'], [1], [null], [{}], [[]]])('rejects non-boolean headIsFork %j', (headIsFork) => {
    expect(() => parseMergeRiskSnapshot({ files: [{ path: 'src/a.ts', status: 'M' }], headIsFork })).toThrow(
      'merge-risk snapshot.headIsFork must be a boolean',
    );
  });

  test.each([
    ['empty file path', { files: [{ path: '', status: 'M' }] }, 'files[0].path must not be empty'],
    ['whitespace file path', { files: [{ path: '   ', status: 'M' }] }, 'files[0].path must not be empty'],
    ['dot-slash file path', { files: [{ path: './', status: 'M' }] }, 'files[0].path must not be empty'],
    ['repeated dot-slash file path', { files: [{ path: '././', status: 'M' }] }, 'files[0].path must not be empty'],
    ['empty rename previousPath', { files: [{ path: 'src/a.ts', status: 'R', previousPath: '' }] }, 'files[0].previousPath must not be empty'],
    ['whitespace rename previousPath', { files: [{ path: 'src/a.ts', status: 'R', previousPath: ' \t ' }] }, 'files[0].previousPath must not be empty'],
    ['dot-slash rename previousPath', { files: [{ path: 'src/a.ts', status: 'R', previousPath: './' }] }, 'files[0].previousPath must not be empty'],
    ['empty copy previousPath', { files: [{ path: 'src/a.ts', status: 'C', previousPath: '' }] }, 'files[0].previousPath must not be empty'],
    ['dot-slash copy previousPath', { files: [{ path: 'src/a.ts', status: 'C', previousPath: './' }] }, 'files[0].previousPath must not be empty'],
    ['empty patch path', { files: [{ path: 'src/a.ts', status: 'M' }], patches: [{ path: '', patch: '+x' }] }, 'patches[0].path must not be empty'],
    ['whitespace patch path', { files: [{ path: 'src/a.ts', status: 'M' }], patches: [{ path: '   ', patch: '+x' }] }, 'patches[0].path must not be empty'],
    ['dot-slash patch path', { files: [{ path: 'src/a.ts', status: 'M' }], patches: [{ path: './', patch: '+x' }] }, 'patches[0].path must not be empty'],
  ])('rejects %s', (_, payload, message) => {
    expect(() => parseMergeRiskSnapshot(payload)).toThrow(message);
  });

  test('valid rename snapshot from data/x.csv still classifies as deletes-data', () => {
    const parsed = parseMergeRiskSnapshot({
      files: [{ path: 'src/a.ts', status: 'R', previousPath: 'data/x.csv' }],
      headRef: 'blackhole/issue-1',
      headIsFork: false,
    });
    expect(classifyMergeRisk(parsed)).toMatchObject({
      automerge: false,
      reasons: [{ category: 'deletes-data', paths: ['data/x.csv'] }],
    });
  });
});

describe('isTestPath', () => {
  test('test and fixture paths are excluded from the SQL deletes-data scan', () => {
    expect(isTestPath('scripts/lib/merge-gate/merge-risk.test.ts')).toBe(true);
    expect(isTestPath('fixtures/ci-verdict/pr-event-green.json')).toBe(true);
    expect(isTestPath('src/cleanup.ts')).toBe(false);
  });
});

describe('a renamed data file', () => {
  const held = (status: string, previousPath: string, path: string) =>
    classifyMergeRisk({ files: [{ path, status, previousPath }] }).reasons.map((r) => [r.category, ...r.paths]);

  test('counts as deleted at its old path only', () => {
    expect(held('R', 'db/old.sql', 'src/a.ts')).toEqual([['deletes-data', 'db/old.sql']]);
    expect(held('R', 'data/rows.json', 'tests/rows.json')).toEqual([['deletes-data', 'data/rows.json']]);
    expect(held('R', 'src/a.ts', 'db/new.sql')).toEqual([]);
    expect(held('C', 'db/old.sql', 'src/a.ts')).toEqual([]);
    expect(held('R', 'tests/fixtures/old.sql', 'src/a.ts')).toEqual([]);
  });
});

describe('merge-risk CLI', () => {
  const tmp = makeTempDir('merge-risk-cli');
  const run = (args: string[]) =>
    spawnSync('bun', ['run', path.join(root, 'scripts', 'merge-risk.ts'), ...args], { encoding: 'utf-8' });

  test('exits 0 on a low-risk snapshot, 1 on high-risk, 2 on a malformed call', () => {
    const green = path.join(tmp, 'green.json');
    fs.writeFileSync(green, JSON.stringify({ files: [{ path: 'src/foo.ts', status: 'M' }], headRef: 'blackhole/issue-1', headIsFork: false }));
    const greenRun = run(['--files', green]);
    expect(greenRun.status).toBe(0);
    expect(JSON.parse(greenRun.stdout).automerge).toBe(true);

    const red = path.join(tmp, 'red.json');
    fs.writeFileSync(red, JSON.stringify({ files: [{ path: '.github/workflows/ci.yml', status: 'M' }], headRef: 'blackhole/issue-1', headIsFork: false }));
    const redRun = run(['--files', red]);
    expect(redRun.status).toBe(1);
    expect(JSON.parse(redRun.stdout).automerge).toBe(false);
    expect(JSON.parse(redRun.stdout).comment).toContain(NEEDS_CHEF_COMMENT_PREFIX);

    expect(run([]).status).toBe(2);
    expect(run(['--bogus', 'x']).status).toBe(2);
  });

  test('--name-status plus --patches plus --head-ref classifies a SQL deletion', () => {
    const names = path.join(tmp, 'names.txt');
    const diff = path.join(tmp, 'pr.diff');
    fs.writeFileSync(names, 'M\tsrc/cleanup.ts\n');
    fs.writeFileSync(diff, 'diff --git a/src/cleanup.ts b/src/cleanup.ts\n@@ -0,0 +1 @@\n+ DROP TABLE users;\n');
    const result = run(['--name-status', names, '--patches', diff, '--head-ref', 'blackhole/issue-3', '--head-is-fork', 'false']);
    expect(result.status).toBe(1);
    expect(JSON.parse(result.stdout).reasons.map((r: { category: string }) => r.category)).toContain('deletes-data');
  });

  test('--config resolves the version bump model; an invalid value is usage (exit 2)', () => {
    const snap = path.join(tmp, 'bump.json');
    fs.writeFileSync(
      snap,
      JSON.stringify({
        files: [{ path: 'package.json', status: 'M' }],
        patches: [{ path: 'package.json', patch: '@@ -1 +1 @@\n-  "version": "1.0.0"\n+  "version": "1.0.1"\n' }],
        headRef: 'blackhole/issue-1', headIsFork: false,
      }),
    );
    const config = (value: unknown) => {
      const file = path.join(tmp, `config-${JSON.stringify(value)?.replace(/\W/g, '') ?? 'none'}.json`);
      fs.writeFileSync(file, JSON.stringify(value));
      return file;
    };
    expect(run(['--files', snap]).status).toBe(1);
    expect(run(['--files', snap, '--config', config({})]).status).toBe(1);
    expect(run(['--files', snap, '--config', config({ release: { version_bump: 'at-cut' } })]).status).toBe(1);
    expect(run(['--files', snap, '--config', config({ release: { version_bump: 'per-pr' } })]).status).toBe(0);
    expect(run(['--files', snap, '--config', config({ release: { version_bump: 'weekly' } })]).status).toBe(2);
  });

  test('--config forwards valid release.hold_paths and rejects invalid release.hold_paths (exit 2)', () => {
    const snap = path.join(tmp, 'held.json');
    fs.writeFileSync(snap, JSON.stringify({ files: [{ path: 'ops/tag.sh', status: 'M' }], headRef: 'blackhole/issue-1', headIsFork: false }));
    const writeCfg = (name: string, value: unknown) => {
      const file = path.join(tmp, name);
      fs.writeFileSync(file, JSON.stringify(value));
      return file;
    };
    expect(run(['--files', snap, '--config', writeCfg('cfg-empty.json', {})]).status).toBe(0);
    const heldRun = run(['--files', snap, '--config', writeCfg('cfg-hold.json', { release: { hold_paths: ['ops/*.sh'] } })]);
    expect(heldRun.status).toBe(1);
    expect(JSON.parse(heldRun.stdout).reasons).toEqual([{ category: 'release-tag', paths: ['ops/tag.sh'] }]);
    expect(run(['--files', snap, '--config', writeCfg('cfg-bad-hold.json', { release: { hold_paths: 'ops/*.sh' } })]).status).toBe(2);
  });

  test('a malformed JSON snapshot is usage (exit 2), not a silent hold', () => {
    const bad = path.join(tmp, 'bad.json');
    fs.writeFileSync(bad, '{');
    expect(run(['--files', bad]).status).toBe(2);
  });

  test.each([
    ['headIsFork-string', { files: [{ path: 'src/a.ts', status: 'M' }], headIsFork: 'true' }, 'snapshot.headIsFork must be a boolean'],
    ['headRef-null', { files: [{ path: 'src/a.ts', status: 'M' }], headRef: null, headIsFork: false }, 'snapshot.headRef must be a string'],
    ['headRef-number', { files: [{ path: 'src/a.ts', status: 'M' }], headRef: 123, headIsFork: false }, 'snapshot.headRef must be a string'],
    ['headIsFork-null', { files: [{ path: 'src/a.ts', status: 'M' }], headIsFork: null }, 'snapshot.headIsFork must be a boolean'],
    ['empty-path', { files: [{ path: '', status: 'M' }], headRef: 'blackhole/issue-1', headIsFork: false }, 'files[0].path must not be empty'],
    ['whitespace-path', { files: [{ path: '   ', status: 'M' }], headRef: 'blackhole/issue-1', headIsFork: false }, 'files[0].path must not be empty'],
    ['dot-slash-path', { files: [{ path: './', status: 'M' }] }, 'files[0].path must not be empty'],
    ['rename-empty-previousPath', { files: [{ path: 'src/a.ts', status: 'R', previousPath: '' }], headRef: 'blackhole/issue-1', headIsFork: false }, 'files[0].previousPath must not be empty'],
    ['rename-whitespace-previousPath', { files: [{ path: 'src/a.ts', status: 'R', previousPath: '   ' }], headRef: 'blackhole/issue-1', headIsFork: false }, 'files[0].previousPath must not be empty'],
    ['rename-dot-slash-previousPath', { files: [{ path: 'src/a.ts', status: 'R', previousPath: './' }], headRef: 'blackhole/issue-1', headIsFork: false }, 'files[0].previousPath must not be empty'],
    ['empty-patch-path', { files: [{ path: 'src/a.ts', status: 'M' }], patches: [{ path: '', patch: '@@ -1 +1 @@\n-a\n+b' }], headRef: 'blackhole/issue-1', headIsFork: false }, 'patches[0].path must not be empty'],
    ['dot-slash-patch-path', { files: [{ path: 'src/a.ts', status: 'M' }], patches: [{ path: 'src/a.ts', patch: '@@ -1 +1 @@\n-a\n+b' }, { path: './', patch: '@@ -1 +1 @@\n-a\n+b' }], headRef: 'blackhole/issue-1', headIsFork: false }, 'patches[1].path must not be empty'],
  ])('malformed snapshot (%s) fails closed with exit 2', (name, payload, message) => {
    const snap = path.join(tmp, `malformed-${name}.json`);
    fs.writeFileSync(snap, JSON.stringify(payload));
    const result = run(['--files', snap]);
    expect(result.status).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain(message);
  });

  test('empty, whitespace-only, or malformed diffs fail closed with exit 2', () => {
    const emptyNs = path.join(tmp, 'empty.txt');
    fs.writeFileSync(emptyNs, '');
    const rEmptyNs = run(['--name-status', emptyNs, '--head-ref', 'blackhole/issue-1', '--head-is-fork', 'false']);
    expect(rEmptyNs.status).toBe(2);
    expect(rEmptyNs.stdout).toBe('');
    expect(rEmptyNs.stderr).toContain('empty diff snapshot');

    const wsNs = path.join(tmp, 'ws.txt');
    fs.writeFileSync(wsNs, '   \r\n\t\n');
    const rWsNs = run(['--name-status', wsNs, '--head-ref', 'blackhole/issue-1', '--head-is-fork', 'false']);
    expect(rWsNs.status).toBe(2);
    expect(rWsNs.stdout).toBe('');
    expect(rWsNs.stderr).toContain('empty diff snapshot');

    const nameOnlyNs = path.join(tmp, 'name-only.txt');
    fs.writeFileSync(nameOnlyNs, '.github/workflows/ci.yml\n');
    const rMalformedNs = run(['--name-status', nameOnlyNs, '--head-ref', 'blackhole/issue-1', '--head-is-fork', 'false']);
    expect(rMalformedNs.status).toBe(2);
    expect(rMalformedNs.stdout).toBe('');
    expect(rMalformedNs.stderr).toContain('line 1');

    const emptyJson = path.join(tmp, 'empty.json');
    fs.writeFileSync(emptyJson, JSON.stringify({ files: [], headRef: 'blackhole/issue-1', headIsFork: false }));
    const rEmptyJson = run(['--files', emptyJson]);
    expect(rEmptyJson.status).toBe(2);
    expect(rEmptyJson.stdout).toBe('');
    expect(rEmptyJson.stderr).toContain('empty diff snapshot');
  });

  afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
});
