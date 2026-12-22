import { afterEach, beforeEach, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { defaultGit } from './merged-branch-cleanup.ts';
import { worktreeStart, type WorktreeStart } from './worktree-start.ts';

const BRANCH = 'blackhole/issue-7';
let dir: string;
let repo: string;
let wt: string;
const git = (cwd: string, ...args: string[]): string => {
  const r = defaultGit(cwd, ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args]);
  if (!r.ok) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
const commit = (cwd: string, message: string): string => {
  git(cwd, 'commit', '-q', '--allow-empty', '-m', message);
  return git(cwd, 'rev-parse', 'HEAD');
};
beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wt-start-')));
  repo = path.join(dir, 'repo');
  wt = path.join(dir, 'wt-7');
  git(dir, 'init', '-q', '--bare', '-b', 'main', 'origin.git');
  git(dir, 'clone', '-q', path.join(dir, 'origin.git'), repo);
  git(repo, 'switch', '-q', '-C', 'main');
  commit(repo, 'init');
  git(repo, 'push', '-q', 'origin', 'main');
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

/** Plans the start, runs the command it gives and returns the plan with the commit the worktree then stands on. */
const start = (isFresh = false): { plan: WorktreeStart; head: string } => {
  const plan = worktreeStart({ repoRoot: repo, wt, branch: BRANCH, base: 'origin/main', isFresh, git: defaultGit });
  if ('error' in plan) throw new Error(plan.error);
  if (plan.args) git(repo, ...plan.args);
  expect(git(plan.path, 'symbolic-ref', '--short', 'HEAD')).toBe(plan.branch);
  return { plan, head: git(plan.path, 'rev-parse', 'HEAD') };
};
/** A branch with one commit of an earlier worker, whose worktree is gone. */
const leftover = (push = false): string => {
  git(repo, 'switch', '-q', '-c', BRANCH);
  const sha = commit(repo, 'half the work');
  if (push) git(repo, 'push', '-q', 'origin', BRANCH);
  git(repo, 'switch', '-q', 'main');
  return sha;
};

test('new work starts at the base', () => {
  const { plan, head } = start();
  expect(plan).toMatchObject({ path: wt, branch: BRANCH, from: 'base' });
  expect(head).toBe(git(repo, 'rev-parse', 'origin/main'));
});

test('an open worktree is reused wherever it is, uncommitted changes included', () => {
  git(repo, 'worktree', 'add', '-q', '-b', BRANCH, path.join(dir, 'elsewhere'));
  expect(start().plan).toEqual({ path: path.join(dir, 'elsewhere'), branch: BRANCH, from: 'worktree', args: null });
});

test('the commits of an earlier worker are kept: local, or pushed from another host', () => {
  const sha = leftover(true);
  expect(start()).toMatchObject({ plan: { from: 'remote-branch' }, head: sha });
  git(repo, 'worktree', 'remove', wt);
  const newer = (git(repo, 'switch', '-q', BRANCH), commit(repo, 'more'));
  git(repo, 'switch', '-q', 'main');
  expect(start()).toMatchObject({ plan: { from: 'local-branch' }, head: newer });
  git(repo, 'worktree', 'remove', wt);
  git(repo, 'branch', '-q', '-D', BRANCH);
  expect(start()).toMatchObject({ plan: { from: 'remote-branch' }, head: sha });
});

test('work that was turned down is left on its branch and the new attempt gets the next name', () => {
  const sha = leftover();
  expect(start(true)).toMatchObject({ plan: { branch: `${BRANCH}-2`, from: 'base' }, head: git(repo, 'rev-parse', 'origin/main') });
  expect(git(repo, 'rev-parse', BRANCH)).toBe(sha);
});

test('a worktree path open on another branch, and an unknown base, are refused', () => {
  const plan = (base: string) => worktreeStart({ repoRoot: repo, wt, branch: BRANCH, base, git: defaultGit });
  expect(plan('origin/nope')).toEqual({ error: 'unknown base origin/nope' });
  git(repo, 'worktree', 'add', '-q', '-b', 'other', wt);
  expect(plan('origin/main')).toMatchObject({ error: expect.stringContaining('is open on other') });
});
