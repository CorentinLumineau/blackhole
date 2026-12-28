import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { cleanGitEnv } from '../git-env-guard.ts';

// Sandbox git plumbing for e2e scenarios: deterministic commit identity/dates/locale, off-checkout
// tree/commit construction, bare origin setup, and branch/worktree preparation for PR events.

/**
 * Adds a commit with this subject to `branch`, created from `from` (default `HEAD`) when absent, without checking it
 * out: history a git guard can read. `files` (repo-relative path → content) are written into the commit's tree only;
 * without them the commit is empty. The checked-out branch is refused: moving it would leave the index behind its own commit.
 */
export type GitCommitStep = { git_commit: string; branch: string; from?: string; files?: Record<string, string> };

/**
 * The `origin` value that gives the sandbox a bare repository of its own, with `main` at the seed commit. The fake forge
 * then takes PR heads from it and writes merges onto it, for a script that fetches, pushes or reads what landed.
 */
export const BARE_ORIGIN = 'bare';

/**
 * Pinned for every git call in the sandbox, the runner's own and the steps' alike: fixed commit identity and dates give
 * a commit made with the same content and parent one id on every run and host (the env, not the repo config, because a
 * host GIT_AUTHOR_* or GIT_COMMITTER_* outranks config), global/system git configs are disabled so host settings such as
 * `commit.gpgsign` cannot leak in, and the C locale keeps git's messages untranslated, both in pinned stderr and in
 * scripts that match git's text. The identity matches `withTempGitRepo`'s repo config.
 */
export const SANDBOX_GIT_ENV = {
  GIT_AUTHOR_NAME: 'campaign',
  GIT_AUTHOR_EMAIL: 'campaign@example.invalid',
  GIT_COMMITTER_NAME: 'campaign',
  GIT_COMMITTER_EMAIL: 'campaign@example.invalid',
  GIT_AUTHOR_DATE: '2026-01-01T00:00:00Z',
  GIT_COMMITTER_DATE: '2026-01-01T00:00:00Z',
  GIT_CONFIG_GLOBAL: os.devNull,
  GIT_CONFIG_NOSYSTEM: '1',
  LC_ALL: 'C',
} as const;

const HOST_GIT_CONFIG_VAR = /^GIT_CONFIG_(?:GLOBAL|SYSTEM|NOSYSTEM|PARAMETERS|COUNT|(?:KEY|VALUE)_.*)$/;

/** `baseEnv` for a git call or a scenario step: host repo and config overrides removed, then `SANDBOX_GIT_ENV` on top. */
export const sandboxGitEnv = (baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv => {
  const env = cleanGitEnv(baseEnv);
  for (const key of Object.keys(env)) {
    if (HOST_GIT_CONFIG_VAR.test(key)) delete env[key];
  }
  return {
    ...env,
    ...SANDBOX_GIT_ENV,
  };
};

// Not exported: `git-network-guard` sees spawn calls only, so a fetch or push through it from another module would go unseen.
const runSandboxGit = (
  repoPath: string,
  args: string[],
  options: { input?: string; extraEnv?: NodeJS.ProcessEnv } = {},
): SpawnSyncReturns<string> =>
  spawnSync('git', ['-C', repoPath, ...args], {
    encoding: 'utf8',
    env: options.extraEnv ? { ...sandboxGitEnv(), ...options.extraEnv } : sandboxGitEnv(),
    ...(options.input === undefined ? {} : { input: options.input }),
  });

/** `parent`'s tree with `files` written in, built in a throwaway index so the checkout's own index is never touched. */
export const commitTree = (repoPath: string, parent: string, files: Record<string, string>): { sha: string } | { stderr: string } => {
  const index = path.join(repoPath, '.git', 'e2e-commit-index');
  const git = (args: string[], input?: string) => runSandboxGit(repoPath, args, { input, extraEnv: { GIT_INDEX_FILE: index } });
  try {
    const read = git(['read-tree', parent]);
    if (read.status !== 0) return { stderr: read.stderr || `git read-tree ${parent} failed` };
    for (const [rel, content] of Object.entries(files)) {
      const blob = git(['hash-object', '-w', '--stdin'], content);
      if (blob.status !== 0) return { stderr: blob.stderr || `git hash-object failed for ${rel}` };
      const added = git(['update-index', '--add', '--cacheinfo', `100644,${blob.stdout.trim()},${rel}`]);
      if (added.status !== 0) return { stderr: added.stderr || `git update-index failed for ${rel}` };
    }
    const written = git(['write-tree']);
    return written.status === 0 ? { sha: written.stdout.trim() } : { stderr: written.stderr || 'git write-tree failed' };
  } finally {
    fs.rmSync(index, { force: true });
  }
};

/** Prints the new commit's sha on stdout; an invalid branch name or a failed git call is a non-zero status. */
export const runGitCommit = (repoPath: string, step: GitCommitStep): { status: number; stdout: string; stderr: string } => {
  const git = (args: string[]) => runSandboxGit(repoPath, args);
  const fail = (ran: ReturnType<typeof git>, what: string) => ({ status: ran.status ?? 1, stdout: '', stderr: ran.stderr || `${what} failed` });
  const valid = git(['check-ref-format', '--branch', step.branch]);
  if (valid.status !== 0) return fail(valid, `${step.branch} is not a valid branch name;`);
  const ref = `refs/heads/${step.branch}`;
  if (git(['symbolic-ref', '--quiet', 'HEAD']).stdout.trim() === ref) {
    return { status: 1, stdout: '', stderr: `git_commit: ${step.branch} is the checked-out branch; commit to another branch\n` };
  }
  const parent = git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).status === 0 ? ref : (step.from ?? 'HEAD');
  const tree = commitTree(repoPath, parent, step.files ?? {});
  if ('stderr' in tree) return { status: 1, stdout: '', stderr: tree.stderr };
  const commit = git(['commit-tree', tree.sha, '-p', parent, '-m', step.git_commit]);
  if (commit.status !== 0) return fail(commit, 'git commit-tree');
  const sha = commit.stdout.trim();
  const moved = git(['update-ref', ref, sha]);
  if (moved.status !== 0) return fail(moved, `git update-ref ${ref}`);
  return { status: 0, stdout: sha, stderr: '' };
};

/** Adds `origin` to the throwaway repo, so forge detection and web URLs see a known host. */
export const applyOrigin = (repoPath: string, url: string): void => {
  const added = runSandboxGit(repoPath, ['remote', 'add', 'origin', url]);
  if (added.status !== 0) throw new Error(`e2e: git remote add origin failed: ${(added.stderr ?? '').trim()}`);
};

/** Makes the `BARE_ORIGIN` repository inside the sandbox's `.git`, so its path is normalised with the sandbox's own. */
export const createBareOrigin = (repoPath: string): void => {
  const bare = path.join(repoPath, '.git', 'e2e-origin.git');
  applyOrigin(repoPath, bare);
  for (const args of [['init', '--quiet', '--bare', bare], ['-C', repoPath, 'push', '--quiet', 'origin', 'HEAD:refs/heads/main']]) {
    const ran = spawnSync('git', args, { encoding: 'utf8', env: sandboxGitEnv() });
    if (ran.status !== 0) throw new Error(`e2e: git ${args.join(' ')} failed: ${(ran.stderr ?? '').trim()}`);
  }
};

/** Creates the empty seed commit that every scenario sandbox starts from. */
export const createSeedCommit = (repoPath: string): void => {
  const seed = runSandboxGit(repoPath, ['-c', 'commit.gpgsign=false', 'commit', '--quiet', '--allow-empty', '-m', 'seed']);
  if (seed.status !== 0) throw new Error(`e2e: git seed commit failed: ${(seed.stderr ?? '').trim()}`);
};

/** Ensures `branch` exists, resolves its real tip SHA, and optionally pushes it to `origin` and checks out a worktree. */
export const prepareTrackedBranch = (
  repoPath: string,
  branch: string,
  options: { push?: boolean; worktree?: string } = {},
): { headSha: string } | { status: number; stderr: string } => {
  const git = (args: string[]) => runSandboxGit(repoPath, args);
  const ref = `refs/heads/${branch}`;
  if (git(['rev-parse', '--verify', '--quiet', ref]).status !== 0) {
    const made = git(['branch', branch, 'HEAD']);
    if (made.status !== 0) {
      return { status: made.status ?? 1, stderr: made.stderr || `git branch ${branch} HEAD failed` };
    }
  }
  const headSha = git(['rev-parse', ref]).stdout.trim();
  if (!headSha) return { status: 1, stderr: `git rev-parse ${ref} printed no sha` };
  const setup = [
    ...(options.push ? [['push', '--quiet', 'origin', `${ref}:${ref}`]] : []),
    ...(options.worktree ? [['worktree', 'add', '--quiet', options.worktree, branch]] : []),
  ];
  for (const args of setup) {
    const ran = git(args);
    if (ran.status !== 0) return { status: ran.status ?? 1, stderr: ran.stderr || `git ${args.join(' ')} failed` };
  }
  return { headSha };
};

/** Forces local `branch` to `HEAD` (used by untracked `open-pr` steps); returns null on success. */
export const forceLocalBranch = (repoPath: string, branch: string): { status: number; stderr: string } | null => {
  const br = runSandboxGit(repoPath, ['branch', '-f', branch, 'HEAD']);
  if (br.status !== 0) {
    return { status: br.status ?? 1, stderr: br.stderr || `git branch -f ${branch} HEAD failed` };
  }
  return null;
};
