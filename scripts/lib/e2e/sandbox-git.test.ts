import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { readOriginUrl, resolveForgeForRepo } from '../forge-detection.ts';
import { withTempGitRepo } from '../test-fixtures.ts';
import {
  applyOrigin,
  BARE_ORIGIN,
  commitTree,
  createBareOrigin,
  createSeedCommit,
  forceLocalBranch,
  prepareTrackedBranch,
  runGitCommit,
  SANDBOX_GIT_ENV,
  sandboxGitEnv,
} from './sandbox-git.ts';

const git = (dir: string, args: string[]) => spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8', env: sandboxGitEnv() });
const gitOut = (dir: string, args: string[]) => git(dir, args).stdout.trim();

describe('sandboxGitEnv', () => {
  test('pins commit identity, dates, and C locale while stripping host GIT_DIR/GIT_WORK_TREE', () => {
    const env = sandboxGitEnv({
      PATH: '/usr/bin',
      GIT_DIR: '/host/.git',
      GIT_WORK_TREE: '/host',
      GIT_AUTHOR_NAME: 'host-dev',
      LC_ALL: 'fr_FR.UTF-8',
    });
    expect(env.GIT_DIR).toBeUndefined();
    expect(env.GIT_WORK_TREE).toBeUndefined();
    expect(env.GIT_AUTHOR_NAME).toBe(SANDBOX_GIT_ENV.GIT_AUTHOR_NAME);
    expect(env.GIT_COMMITTER_DATE).toBe(SANDBOX_GIT_ENV.GIT_COMMITTER_DATE);
    expect(env.LC_ALL).toBe('C');
  });

  test('isolates host git config variables and points GIT_CONFIG_GLOBAL to os.devNull with GIT_CONFIG_NOSYSTEM=1', () => {
    const env = sandboxGitEnv({
      PATH: '/usr/bin',
      GIT_CONFIG_GLOBAL: '/host/.gitconfig',
      GIT_CONFIG_SYSTEM: '/host/etc/gitconfig',
      GIT_CONFIG_NOSYSTEM: '0',
      GIT_CONFIG_PARAMETERS: "'commit.gpgsign=true'",
      GIT_CONFIG_COUNT: '2',
      GIT_CONFIG_KEY_0: 'commit.gpgsign',
      GIT_CONFIG_VALUE_0: 'true',
      GIT_CONFIG_KEY_1: 'gpg.program',
      GIT_CONFIG_VALUE_1: '/nonexistent-gpg',
    });
    expect(env.GIT_CONFIG_GLOBAL).toBe(os.devNull);
    expect(env.GIT_CONFIG_NOSYSTEM).toBe('1');
    expect(env.GIT_CONFIG_SYSTEM).toBeUndefined();
    expect(env.GIT_CONFIG_PARAMETERS).toBeUndefined();
    expect(env.GIT_CONFIG_COUNT).toBeUndefined();
    expect(env.GIT_CONFIG_KEY_0).toBeUndefined();
    expect(env.GIT_CONFIG_VALUE_0).toBeUndefined();
    expect(env.GIT_CONFIG_KEY_1).toBeUndefined();
    expect(env.GIT_CONFIG_VALUE_1).toBeUndefined();
  });
});

describe('createSeedCommit', () => {
  test('ignores host GIT_CONFIG_* commit.gpgsign overrides and produces a deterministic seed commit', async () => {
    let baselineSha = '';
    await withTempGitRepo('sandbox-git-seed-clean-', async (repo) => {
      createSeedCommit(repo);
      baselineSha = gitOut(repo, ['rev-parse', 'HEAD']);
    });

    const overrides: Record<string, string> = {
      GIT_CONFIG_COUNT: '2',
      GIT_CONFIG_KEY_0: 'commit.gpgsign',
      GIT_CONFIG_VALUE_0: 'true',
      GIT_CONFIG_KEY_1: 'gpg.program',
      GIT_CONFIG_VALUE_1: '/nonexistent-gpg',
    };
    const saved = Object.fromEntries(Object.keys(overrides).map((key) => [key, process.env[key]]));
    Object.assign(process.env, overrides);
    try {
      await withTempGitRepo('sandbox-git-seed-host-gpg-', async (repo) => {
        createSeedCommit(repo);
        expect(gitOut(repo, ['rev-parse', 'HEAD'])).toBe(baselineSha);
      });
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  test('ignores repo-level commit.gpgsign=true and produces the same deterministic seed commit', async () => {
    let baselineSha = '';
    await withTempGitRepo('sandbox-git-seed-repo-clean-', async (repo) => {
      createSeedCommit(repo);
      baselineSha = gitOut(repo, ['rev-parse', 'HEAD']);
    });

    await withTempGitRepo('sandbox-git-seed-repo-gpg-', async (repo) => {
      git(repo, ['config', 'commit.gpgsign', 'true']);
      git(repo, ['config', 'gpg.program', '/nonexistent-gpg']);
      createSeedCommit(repo);
      expect(gitOut(repo, ['rev-parse', 'HEAD'])).toBe(baselineSha);
    });
  });
});

describe('commitTree', () => {
  test('builds a tree with files in a throwaway index without touching the checkout index', async () => {
    await withTempGitRepo('sandbox-git-tree-', async (repo) => {
      createSeedCommit(repo);
      const tree = commitTree(repo, 'HEAD', { 'src/a.txt': 'hello\n', 'src/b.txt': 'world\n' });
      expect('sha' in tree).toBe(true);
      if ('sha' in tree) {
        expect(tree.sha).toMatch(/^[0-9a-f]{40}$/);
        expect(gitOut(repo, ['cat-file', '-p', `${tree.sha}:src/a.txt`])).toBe('hello');
        expect(gitOut(repo, ['cat-file', '-p', `${tree.sha}:src/b.txt`])).toBe('world');
      }
      expect(gitOut(repo, ['ls-files'])).toBe('');
      expect(fs.existsSync(path.join(repo, '.git', 'e2e-commit-index'))).toBe(false);
    });
  });

  test('returns stderr and still removes the throwaway index when parent ref does not exist', async () => {
    await withTempGitRepo('sandbox-git-tree-err-', async (repo) => {
      createSeedCommit(repo);
      const tree = commitTree(repo, 'refs/heads/does-not-exist', { 'a.txt': 'x' });
      expect('stderr' in tree).toBe(true);
      expect(fs.existsSync(path.join(repo, '.git', 'e2e-commit-index'))).toBe(false);
    });
  });
});

describe('runGitCommit', () => {
  test('creates a branch from HEAD or from an explicit parent, chains commits, and is deterministic across repos', async () => {
    let firstSha = '';
    await withTempGitRepo('sandbox-git-commit-a-', async (repo) => {
      createSeedCommit(repo);
      const first = runGitCommit(repo, { git_commit: 'first', branch: 'feat-1', files: { 'a.txt': 'one\n' } });
      expect(first).toMatchObject({ status: 0, stderr: '' });
      firstSha = first.stdout;
      const second = runGitCommit(repo, { git_commit: 'second', branch: 'feat-1', files: { 'b.txt': 'two\n' } });
      expect(second.status).toBe(0);
      expect(gitOut(repo, ['rev-parse', 'feat-1^'])).toBe(firstSha);
      const stacked = runGitCommit(repo, { git_commit: 'child', branch: 'feat-2', from: 'feat-1', files: { 'c.txt': 'three\n' } });
      expect(stacked.status).toBe(0);
      expect(gitOut(repo, ['rev-parse', 'feat-2^'])).toBe(second.stdout);
      expect(gitOut(repo, ['show', 'feat-2:a.txt'])).toBe('one');
      expect(gitOut(repo, ['show', 'feat-2:c.txt'])).toBe('three');
    });

    await withTempGitRepo('sandbox-git-commit-b-', async (repo) => {
      createSeedCommit(repo);
      const first = runGitCommit(repo, { git_commit: 'first', branch: 'feat-1', files: { 'a.txt': 'one\n' } });
      expect(first.stdout).toBe(firstSha);
    });
  });

  test('rejects invalid branch names and the currently checked-out branch', async () => {
    await withTempGitRepo('sandbox-git-commit-err-', async (repo) => {
      createSeedCommit(repo);
      const invalid = runGitCommit(repo, { git_commit: 'x', branch: 'bad..branch' });
      expect(invalid.status).not.toBe(0);
      expect(invalid.stderr).toContain('bad..branch');

      const current = gitOut(repo, ['symbolic-ref', '--short', 'HEAD']);
      const onHead = runGitCommit(repo, { git_commit: 'x', branch: current });
      expect(onHead.status).toBe(1);
      expect(onHead.stderr).toContain('is the checked-out branch');
    });
  });
});

describe('applyOrigin and createBareOrigin', () => {
  test('applyOrigin configures origin and throws when origin already exists', async () => {
    await withTempGitRepo('sandbox-git-origin-', async (repo) => {
      applyOrigin(repo, 'https://gitea.e2e.invalid/acme/widgets.git');
      expect(readOriginUrl(repo)).toBe('https://gitea.e2e.invalid/acme/widgets.git');
      expect(resolveForgeForRepo(repo)).toMatchObject({ ok: true, forge: 'gitea', host: 'gitea.e2e.invalid' });
      expect(() => applyOrigin(repo, 'https://example.invalid/a/b.git')).toThrow(/git remote add origin failed/);
    });
  });

  test('createBareOrigin initializes .git/e2e-origin.git and pushes HEAD to refs/heads/main', async () => {
    expect(BARE_ORIGIN).toBe('bare');
    await withTempGitRepo('sandbox-git-bare-', async (repo) => {
      createSeedCommit(repo);
      createBareOrigin(repo);
      const barePath = path.join(repo, '.git', 'e2e-origin.git');
      expect(readOriginUrl(repo)).toBe(barePath);
      expect(fs.existsSync(path.join(barePath, 'HEAD'))).toBe(true);
      const headSha = gitOut(repo, ['rev-parse', 'HEAD']);
      const bareMainSha = spawnSync('git', ['--git-dir', barePath, 'rev-parse', 'refs/heads/main'], { encoding: 'utf8', env: sandboxGitEnv() }).stdout.trim();
      expect(bareMainSha).toBe(headSha);
    });
  });
});

describe('prepareTrackedBranch and forceLocalBranch', () => {
  test('creates a missing branch from HEAD, preserves an existing commit, pushes to bare origin, and creates a worktree', async () => {
    await withTempGitRepo('sandbox-git-tracked-', async (repo) => {
      createSeedCommit(repo);
      createBareOrigin(repo);

      const created = prepareTrackedBranch(repo, 'new-branch', { push: true });
      expect('headSha' in created).toBe(true);
      if ('headSha' in created) {
        expect(created.headSha).toBe(gitOut(repo, ['rev-parse', 'HEAD']));
        const barePath = path.join(repo, '.git', 'e2e-origin.git');
        const pushedSha = spawnSync('git', ['--git-dir', barePath, 'rev-parse', 'refs/heads/new-branch'], { encoding: 'utf8', env: sandboxGitEnv() }).stdout.trim();
        expect(pushedSha).toBe(created.headSha);
      }

      const committed = runGitCommit(repo, { git_commit: 'work', branch: 'pre-existing', files: { 'w.txt': 'ok\n' } });
      const tracked = prepareTrackedBranch(repo, 'pre-existing', { push: true, worktree: '.worktrees/pre' });
      expect('headSha' in tracked).toBe(true);
      if ('headSha' in tracked) {
        expect(tracked.headSha).toBe(committed.stdout);
      }
      expect(fs.existsSync(path.join(repo, '.worktrees', 'pre', 'w.txt'))).toBe(true);
    });
  });

  test('forceLocalBranch moves an existing branch to HEAD', async () => {
    await withTempGitRepo('sandbox-git-force-', async (repo) => {
      createSeedCommit(repo);
      const ahead = runGitCommit(repo, { git_commit: 'work', branch: 'moved' });
      expect(gitOut(repo, ['rev-parse', 'refs/heads/moved'])).toBe(ahead.stdout);
      expect(forceLocalBranch(repo, 'moved')).toBeNull();
      expect(gitOut(repo, ['rev-parse', 'refs/heads/moved'])).toBe(gitOut(repo, ['rev-parse', 'HEAD']));
    });
  });

  test('prepareTrackedBranch reports a failed push and a failed worktree instead of a head sha', async () => {
    await withTempGitRepo('sandbox-git-setup-err-', async (repo) => {
      createSeedCommit(repo);
      const noOrigin = prepareTrackedBranch(repo, 'unpushed', { push: true });
      expect(noOrigin).toMatchObject({ status: expect.any(Number), stderr: expect.stringContaining('origin') });

      fs.mkdirSync(path.join(repo, 'taken'));
      fs.writeFileSync(path.join(repo, 'taken', 'file.txt'), 'x');
      const noWorktree = prepareTrackedBranch(repo, 'unplaced', { worktree: 'taken' });
      expect(noWorktree).toMatchObject({ status: expect.any(Number), stderr: expect.stringContaining('taken') });
    });
  });

  test('returns a non-zero error for invalid ref names in both prepareTrackedBranch and forceLocalBranch', async () => {
    await withTempGitRepo('sandbox-git-branch-err-', async (repo) => {
      createSeedCommit(repo);
      const trackedErr = prepareTrackedBranch(repo, 'bad..branch');
      expect('status' in trackedErr).toBe(true);
      if ('status' in trackedErr) {
        expect(trackedErr.status).not.toBe(0);
        expect(trackedErr.stderr).toContain('not a valid branch name');
      }

      const forceErr = forceLocalBranch(repo, 'bad..branch');
      expect(forceErr).not.toBeNull();
      expect(forceErr?.status).not.toBe(0);
      expect(forceErr?.stderr).toContain('not a valid branch name');

      expect(forceLocalBranch(repo, 'valid-branch')).toBeNull();
      expect(gitOut(repo, ['rev-parse', 'refs/heads/valid-branch'])).toBe(gitOut(repo, ['rev-parse', 'HEAD']));
    });
  });
});
