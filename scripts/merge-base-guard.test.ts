import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'child_process';
import * as path from 'path';
import { withTempDir } from './lib/test-fixtures.ts';
import { landedOnBranch } from './lib/merge-gate/merge-base.ts';
import { RECENT_COMMIT_WINDOW, readPostMergeLog, type GitRunner } from './merge-base-guard.ts';

const root = path.resolve(import.meta.dirname);
const scriptPath = path.join(root, 'merge-base-guard.ts');

const runGuard = (args: string[]) =>
  spawnSync('bun', ['run', '--cwd', path.join(root, '..'), scriptPath, ...args], {
    encoding: 'utf-8',
  });

const git = (repo: string, args: string[]) =>
  spawnSync('git', ['-C', repo, ...args], {
    encoding: 'utf-8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    },
  });

// A repo whose `git fetch origin <branch>` genuinely succeeds: without a reachable origin every
// post-merge run would take the transport-failure path and no test could exercise the landing
// verdicts at all.
function withOriginBackedRepo<T>(fn: (ctx: { repo: string; origin: string }) => T): T {
  return withTempDir('merge-base-guard-origin', (origin) =>
    withTempDir('merge-base-guard-repo', (repo) => {
      spawnSync('git', ['init', '--bare', '--initial-branch', 'main', origin]);
      git(repo, ['init', '--initial-branch', 'main']);
      git(repo, ['remote', 'add', 'origin', origin]);
      git(repo, ['commit', '--allow-empty', '-m', 'chore: root commit']);
      git(repo, ['push', 'origin', 'main']);
      return fn({ repo, origin });
    }),
  );
}

// A repo with a commit on `main` and no remote at all — every git fetch here exits non-zero.
function withRemotelessRepo<T>(fn: (repo: string) => T): T {
  return withTempDir('merge-base-guard-remoteless', (repo) => {
    git(repo, ['init', '--initial-branch', 'main']);
    git(repo, ['commit', '--allow-empty', '-m', 'feat(merge): land the thing (#4242)']);
    return fn(repo);
  });
}

const postMerge = (extra: string[]) => runGuard(['--mode', 'post-merge', ...extra]);

describe('merge-base-guard CLI — usage contract', () => {
  test('exits 2 with usage when --mode is absent', () => {
    const result = runGuard(['--base-ref', 'main', '--target-branch', 'main']);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('Usage:');
  });

  test('exits 2 on an unknown mode', () => {
    const result = runGuard(['--mode', 'sideways', '--base-ref', 'main', '--target-branch', 'main']);
    expect(result.status).toBe(2);
  });

  test('exits 2 when a pre-merge flag is missing', () => {
    expect(runGuard(['--mode', 'pre-merge', '--base-ref', 'main']).status).toBe(2);
  });

  test('exits 2 when --repo-root is relative in post-merge mode', () => {
    const result = postMerge([
      '--pr',
      '42',
      '--target-branch',
      'main',
      '--repo-root',
      'relative/path',
    ]);
    expect(result.status).toBe(2);
  });

  // Regression coverage: a complete, valid required-flag set alongside one unrecognized flag
  // must still exit 2 — an unrecognized flag is malformed usage, not a value to silently drop.
  test('exits 2 with usage when a valid pre-merge flag set carries one unrecognized flag', () => {
    const result = runGuard([
      '--mode',
      'pre-merge',
      '--base-ref',
      'main',
      '--target-branch',
      'main',
      '--bogus-flag',
    ]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('Usage:');
  });
});

describe('merge-base-guard CLI — pre-merge mode', () => {
  test('exits 0 when the PR base is the campaign target branch', () => {
    const result = runGuard(['--mode', 'pre-merge', '--base-ref', 'main', '--target-branch', 'main']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('ok');
  });

  test('exits 1 and names both branches on an un-opted-in stacked base', () => {
    const result = runGuard([
      '--mode',
      'pre-merge',
      '--base-ref',
      'blackhole/issue-700',
      '--target-branch',
      'main',
    ]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('blackhole/issue-700');
    expect(result.stderr).toContain('main');
  });

  test('exits 0 when the stacked-merge opt-in names the actual base', () => {
    const result = runGuard([
      '--mode',
      'pre-merge',
      '--base-ref',
      'blackhole/issue-700',
      '--target-branch',
      'main',
      '--stacked-into',
      'blackhole/issue-700',
    ]);
    expect(result.status).toBe(0);
  });
});

describe('merge-base-guard CLI — post-merge landing verdicts', () => {
  test('exits 0 only because the fetch pulled a commit the local repo had never seen', () => {
    withOriginBackedRepo(({ repo, origin }) => {
      withTempDir('merge-base-guard-publisher', (publisher) => {
        spawnSync('git', ['clone', origin, publisher], { encoding: 'utf-8' });
        git(publisher, ['commit', '--allow-empty', '-m', 'feat(merge): squashed (#5150)']);
        git(publisher, ['push', 'origin', 'main']);

        // The landing is invisible to `repo` until the guard's own fetch runs — so a pass here is
        // evidence the fetch happened, not that a stale local ref happened to contain the subject.
        expect(git(repo, ['log', 'origin/main', '--format=%s']).stdout).not.toContain('#5150');

        const result = postMerge([
          '--pr',
          '5150',
          '--target-branch',
          'main',
          '--repo-root',
          repo,
          '--attempts',
          '1',
          '--interval-ms',
          '1',
        ]);
        expect(result.status).toBe(0);
        expect(result.stdout).toContain('#5150');
      });
    });
  });

  test('exits 2 for a dash-leading --target-branch without fetching it', () => {
    withOriginBackedRepo(({ repo }) => {
      const result = postMerge(['--pr', '1234', '--target-branch', '-q', '--repo-root', repo, '--attempts', '1', '--interval-ms', '1']);
      expect(result.status).toBe(2);
      expect(result.stderr).toContain("refusing branch starting with '-': -q");
      expect(git(repo, ['rev-parse', '--verify', '--quiet', 'FETCH_HEAD']).status).not.toBe(0);
    });
  });

  test('exits 1 for a commit that exists on a sibling branch but not on --target-branch', () => {
    withOriginBackedRepo(({ repo }) => {
      git(repo, ['checkout', '-b', 'blackhole/issue-1234']);
      git(repo, ['commit', '--allow-empty', '-m', 'feat(merge): sibling-only work (#1234)']);
      git(repo, ['push', 'origin', 'blackhole/issue-1234']);
      git(repo, ['checkout', 'main']);

      const miss = postMerge([
        '--pr',
        '1234',
        '--target-branch',
        'main',
        '--repo-root',
        repo,
        '--attempts',
        '1',
        '--interval-ms',
        '1',
      ]);
      expect(miss.status).toBe(1);
      expect(miss.stderr).toContain('did not land');

      // Same repo, same PR, same moment — only --target-branch differs. A guard that ignored the
      // flag for the log read would have to give both runs the same verdict.
      const hit = postMerge([
        '--pr',
        '1234',
        '--target-branch',
        'blackhole/issue-1234',
        '--repo-root',
        repo,
        '--attempts',
        '1',
        '--interval-ms',
        '1',
      ]);
      expect(hit.status).toBe(0);
    });
  });

  test('spends the whole retry budget before calling a miss terminal', () => {
    withOriginBackedRepo(({ repo }) => {
      const result = postMerge([
        '--pr',
        '9999',
        '--target-branch',
        'main',
        '--repo-root',
        repo,
        '--attempts',
        '2',
        '--interval-ms',
        '1',
      ]);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('after 2 attempt(s)');
    });
  });
});

describe('merge-base-guard CLI — verification that could not run', () => {
  test('exits 3 rather than reporting a landing when the fetch fails', () => {
    withRemotelessRepo((repo) => {
      const result = postMerge([
        '--pr',
        '4242',
        '--target-branch',
        'main',
        '--repo-root',
        repo,
        '--attempts',
        '1',
        '--interval-ms',
        '1',
      ]);
      expect(result.status).toBe(3);
      expect(result.stderr).toContain('verification could not run');
      expect(result.stderr).toContain('fetch');
      expect(result.stdout).not.toContain('ok');
    });
  });

  test('exits 3 rather than reporting a miss when the fetch fails', () => {
    withRemotelessRepo((repo) => {
      const result = postMerge([
        '--pr',
        '9999',
        '--target-branch',
        'main',
        '--repo-root',
        repo,
        '--attempts',
        '2',
        '--interval-ms',
        '1',
      ]);
      expect(result.status).toBe(3);
      expect(result.stderr).toContain('verification could not run');
      expect(result.stderr).not.toContain('did not land');
    });
  });

  test('exits 3 when the target branch does not resolve at all', () => {
    withOriginBackedRepo(({ repo }) => {
      const result = postMerge([
        '--pr',
        '4242',
        '--target-branch',
        'no-such-branch',
        '--repo-root',
        repo,
        '--attempts',
        '1',
        '--interval-ms',
        '1',
      ]);
      expect(result.status).toBe(3);
      expect(result.stderr).toContain('verification could not run');
      expect(result.stderr).toContain('no-such-branch');
    });
  });
});

describe('merge-base-guard CLI — plan-base mode (issue #2362)', () => {
  const planBase = (extra: string[]) => runGuard(['--mode', 'plan-base', ...extra]);

  test('exits 0 when plan_base_commit is an ancestor of origin/main even while HEAD is on a checkpoint branch', () => {
    withOriginBackedRepo(({ repo }) => {
      const mainSha = git(repo, ['rev-parse', 'origin/main']).stdout.trim();
      git(repo, ['checkout', '-b', 'claude/campaign-checkpoint-2026-12-14']);
      git(repo, ['commit', '--allow-empty', '-m', 'docs(campaign): checkpoint']);

      const result = planBase(['--base-commit', mainSha, '--target-branch', 'main', '--repo-root', repo]);
      expect(result.status).toBe(0);
      expect(result.stdout).toContain('ok');
    });
  });

  test('exits 1 when plan_base_commit is on an unmerged checkpoint branch not on origin/main', () => {
    withOriginBackedRepo(({ repo }) => {
      git(repo, ['checkout', '-b', 'claude/campaign-checkpoint-2026-12-14']);
      git(repo, ['commit', '--allow-empty', '-m', 'docs(campaign): checkpoint']);
      const checkpointSha = git(repo, ['rev-parse', 'HEAD']).stdout.trim();

      const result = planBase(['--base-commit', checkpointSha, '--target-branch', 'main', '--repo-root', repo]);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('not an ancestor of origin/main');
    });
  });

  test('fetches origin/main before checking so a commit landed remotely passes', () => {
    withOriginBackedRepo(({ repo, origin }) => {
      withTempDir('merge-base-guard-plan-pub', (publisher) => {
        spawnSync('git', ['clone', origin, publisher], { encoding: 'utf-8' });
        git(publisher, ['commit', '--allow-empty', '-m', 'feat: remote main tip']);
        git(publisher, ['push', 'origin', 'main']);
        const remoteMainSha = git(publisher, ['rev-parse', 'HEAD']).stdout.trim();

        const result = planBase(['--base-commit', remoteMainSha, '--target-branch', 'main', '--repo-root', repo]);
        expect(result.status).toBe(0);
      });
    });
  });

  test('exits 2 on missing flags, relative --repo-root, or dash-leading --base-commit/--target-branch', () => {
    withOriginBackedRepo(({ repo }) => {
      expect(planBase(['--target-branch', 'main', '--repo-root', repo]).status).toBe(2);
      expect(planBase(['--base-commit', 'abc1234', '--target-branch', 'main', '--repo-root', 'rel']).status).toBe(2);
      expect(planBase(['--base-commit', '-q', '--target-branch', 'main', '--repo-root', repo]).status).toBe(2);
      expect(planBase(['--base-commit', 'abc1234', '--target-branch', '-q', '--repo-root', repo]).status).toBe(2);
    });
  });

  test('exits 3 when target branch does not exist on origin', () => {
    withOriginBackedRepo(({ repo }) => {
      const mainSha = git(repo, ['rev-parse', 'origin/main']).stdout.trim();
      const result = planBase(['--base-commit', mainSha, '--target-branch', 'no-such-branch', '--repo-root', repo]);
      expect(result.status).toBe(3);
      expect(result.stderr).toContain('verification could not run');
    });
  });

  test('in a remoteless repo, validates against local target branch (exit 0 on main, exit 1 on checkpoint branch)', () => {
    withRemotelessRepo((repo) => {
      const mainSha = git(repo, ['rev-parse', 'main']).stdout.trim();
      git(repo, ['checkout', '-b', 'claude/campaign-checkpoint-2026-12-14']);
      git(repo, ['commit', '--allow-empty', '-m', 'docs(campaign): checkpoint']);
      const checkpointSha = git(repo, ['rev-parse', 'HEAD']).stdout.trim();

      expect(planBase(['--base-commit', mainSha, '--target-branch', 'main', '--repo-root', repo]).status).toBe(0);
      const bad = planBase(['--base-commit', checkpointSha, '--target-branch', 'main', '--repo-root', repo]);
      expect(bad.status).toBe(1);
      expect(bad.stderr).toContain('not an ancestor of main');
    });
  });
});

describe('merge-base-guard CLI: which commit proves a landing', () => {
  const landing = (repo: string, pr: string) =>
    postMerge(['--pr', pr, '--target-branch', 'main', '--repo-root', repo, '--attempts', '1', '--interval-ms', '1']);

  test('a commit that only mentions the PR does not land it, the one that merged it does', () => {
    withOriginBackedRepo(({ repo }) => {
      git(repo, ['commit', '--allow-empty', '-m', 'fix(pr): resolve merge conflict on PR #12 (#15)']);
      git(repo, ['push', 'origin', 'main']);
      expect(landing(repo, '12').status).toBe(1);
      expect(landing(repo, '15').status).toBe(0);
    });
  });

  test('a GitLab merge is found by the merge request line of its body', () => {
    withOriginBackedRepo(({ repo }) => {
      git(repo, ['commit', '--allow-empty', '-m', "Merge branch 'x' into 'main'", '-m', 'fix(x): thing', '-m', 'See merge request group/project!12']);
      git(repo, ['push', 'origin', 'main']);
      expect(landing(repo, '12').status).toBe(0);
      expect(landing(repo, '1').status).toBe(1);
    });
  });

  test('PR #1 is not shadowed by a newer commit landing #10 or mentioning PR #1', () => {
    withOriginBackedRepo(({ repo }) => {
      git(repo, ['commit', '--allow-empty', '-m', 'feat(core): initial landing (#1)']);
      git(repo, ['commit', '--allow-empty', '-m', 'fix(pr): follow-up on PR #1 (#2)']);
      git(repo, ['commit', '--allow-empty', '-m', 'feat(core): tenth PR (#10)']);
      git(repo, ['push', 'origin', 'main']);
      expect(landing(repo, '1').status).toBe(0);
      expect(landing(repo, '10').status).toBe(0);
      expect(landing(repo, '3').status).toBe(1);
    });
  });

  test('GitLab MR !1 is not shadowed by a newer commit landing !10', () => {
    withOriginBackedRepo(({ repo }) => {
      git(repo, ['commit', '--allow-empty', '-m', "Merge branch 'a' into 'main'", '-m', 'See merge request group/project!1']);
      git(repo, ['commit', '--allow-empty', '-m', "Merge branch 'b' into 'main'", '-m', 'See merge request group/project!10']);
      git(repo, ['push', 'origin', 'main']);
      expect(landing(repo, '1').status).toBe(0);
      expect(landing(repo, '10').status).toBe(0);
      expect(landing(repo, '2').status).toBe(1);
    });
  });
});

describe('readPostMergeLog — bounded scans and short-circuiting (#3274)', () => {
  test('short-circuits before spawning the GitLab git log when the first bounded scan finds (#N)', () => {
    const calls: string[][] = [];
    const runGit: GitRunner = (_repoRoot, args) => {
      calls.push(args);
      return {
        status: 0,
        stdout: 'a1b2c3d feat(merge): land near tip (#42)\n0000001 chore: older (#41)\n',
      };
    };

    const output = readPostMergeLog({
      repoRoot: '/stub/repo',
      ref: 'origin/main',
      prNumber: 42,
      runGit,
    });

    expect(landedOnBranch(output, 42)).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual(['log', 'origin/main', '-n', String(RECENT_COMMIT_WINDOW), '--format=%H %s']);
  });

  test('bounded recent scan resolves #1 even when a newer commit mentions #10, without calling GitLab log', () => {
    const calls: string[][] = [];
    const runGit: GitRunner = (_repoRoot, args) => {
      calls.push(args);
      return {
        status: 0,
        stdout: [
          'aaaaaaa feat: newer PR (#10)',
          'bbbbbbb fix: reference PR #1 (#2)',
          'ccccccc feat: first PR (#1)',
        ].join('\n') + '\n',
      };
    };

    const output = readPostMergeLog({
      repoRoot: '/stub/repo',
      ref: 'origin/main',
      prNumber: 1,
      runGit,
    });

    expect(landedOnBranch(output, 1)).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain('-n');
  });

  test('falls back to bounded GitLab body scan when subjects do not match, and distinguishes !1 from !10', () => {
    const calls: string[][] = [];
    const runGit: GitRunner = (_repoRoot, args) => {
      calls.push(args);
      if (calls.length === 1) {
        return {
          status: 0,
          stdout: "aaaaaaa Merge branch 'b' into 'main'\nbbbbbbb Merge branch 'a' into 'main'\n",
        };
      }
      return {
        status: 0,
        stdout: [
          'aaaaaaa',
          "Merge branch 'b' into 'main'\n\nSee merge request group/project!10\n",
          'bbbbbbb',
          "Merge branch 'a' into 'main'\n\nSee merge request group/project!1\n",
          '',
        ].join('\0'),
      };
    };

    const output = readPostMergeLog({
      repoRoot: '/stub/repo',
      ref: 'origin/main',
      prNumber: 1,
      runGit,
    });

    expect(landedOnBranch(output, 1)).toBe(true);
    expect(output).toContain('bbbbbbb See merge request !1');
    expect(calls).toHaveLength(2);
    expect(calls[1]).toEqual(['log', 'origin/main', '-z', '-n', String(RECENT_COMMIT_WINDOW), '--format=%H%x00%B']);
  });

  test('skips deep-history fallback on intermediate retries and on histories shorter than the recent window', () => {
    const intermediateCalls: string[][] = [];
    const fullWindowSubjects = 'aaaaaaa chore: c2\nbbbbbbb chore: c1\n';
    const intermediateOut = readPostMergeLog({
      repoRoot: '/stub/repo',
      ref: 'origin/main',
      prNumber: 99,
      recentWindow: 2,
      allowDeepFallback: false,
      runGit: (_repoRoot, args) => {
        intermediateCalls.push(args);
        return { status: 0, stdout: intermediateCalls.length === 1 ? fullWindowSubjects : '' };
      },
    });
    expect(intermediateOut).toBe('');
    expect(intermediateCalls).toHaveLength(2);

    const shortHistoryCalls: string[][] = [];
    const shortHistoryOut = readPostMergeLog({
      repoRoot: '/stub/repo',
      ref: 'origin/main',
      prNumber: 99,
      recentWindow: 5,
      allowDeepFallback: true,
      runGit: (_repoRoot, args) => {
        shortHistoryCalls.push(args);
        return { status: 0, stdout: shortHistoryCalls.length === 1 ? fullWindowSubjects : '' };
      },
    });
    expect(shortHistoryOut).toBe('');
    expect(shortHistoryCalls).toHaveLength(2);
  });

  test('final attempt falls back past the recent window, short-circuits on deep GitHub match, and bounds deep GitLab with --max-count=1', () => {
    const githubDeepCalls: string[][] = [];
    const githubDeepOut = readPostMergeLog({
      repoRoot: '/stub/repo',
      ref: 'origin/main',
      prNumber: 7,
      recentWindow: 2,
      allowDeepFallback: true,
      runGit: (_repoRoot, args) => {
        githubDeepCalls.push(args);
        if (githubDeepCalls.length === 1) return { status: 0, stdout: 'aaaaaaa chore: c2\nbbbbbbb chore: c1\n' };
        if (githubDeepCalls.length === 2) return { status: 0, stdout: '' };
        return { status: 0, stdout: 'ccccccc feat: deep landing (#7)\n' };
      },
    });
    expect(landedOnBranch(githubDeepOut, 7)).toBe(true);
    expect(githubDeepCalls).toHaveLength(3);

    const gitlabDeepCalls: string[][] = [];
    const gitlabDeepOut = readPostMergeLog({
      repoRoot: '/stub/repo',
      ref: 'origin/main',
      prNumber: 7,
      recentWindow: 2,
      allowDeepFallback: true,
      runGit: (_repoRoot, args) => {
        gitlabDeepCalls.push(args);
        if (gitlabDeepCalls.length === 1) return { status: 0, stdout: 'aaaaaaa chore: c2\nbbbbbbb chore: c1\n' };
        if (gitlabDeepCalls.length === 2) return { status: 0, stdout: '' };
        if (gitlabDeepCalls.length === 3) return { status: 0, stdout: '' };
        return { status: 0, stdout: 'ddddddd See merge request !7\n' };
      },
    });
    expect(landedOnBranch(gitlabDeepOut, 7)).toBe(true);
    expect(gitlabDeepCalls).toHaveLength(4);
    expect(gitlabDeepCalls[3]).toContain('--max-count=1');
  });
});
