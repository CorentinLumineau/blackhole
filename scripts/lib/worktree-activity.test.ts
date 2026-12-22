import { afterEach, beforeEach, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { defaultGit } from './merged-branch-cleanup.ts';
import { worktreeActivity } from './worktree-activity.ts';

let dir: string;
let repo: string;
const git = (cwd: string, ...args: string[]): void => {
  const r = defaultGit(cwd, ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args]);
  if (!r.ok) throw new Error(r.stderr);
};
beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wt-activity-')));
  repo = path.join(dir, 'repo');
  fs.mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'a');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'init');
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const HOUR = 3_600_000;
const age = (file: string, hours: number): void => fs.utimesSync(file, new Date(Date.now() - hours * HOUR), new Date(Date.now() - hours * HOUR));
const hoursAgo = (at: number | null): number | null => (at === null ? null : Math.round((Date.now() - at) / HOUR));

test('dates an issue by the reflog and the changed files of its worktree, not by the index a status rewrites', () => {
  const wt = path.join(dir, 'wt-7');
  git(repo, 'worktree', 'add', '-q', '-b', 'blackhole/issue-7', wt);
  const admin = path.join(repo, '.git', 'worktrees', 'wt-7');
  age(path.join(admin, 'logs', 'HEAD'), 5);
  git(wt, 'status');
  expect(hoursAgo(worktreeActivity(repo, defaultGit)(7))).toBe(5);

  fs.writeFileSync(path.join(wt, 'a.txt'), 'changed');
  age(path.join(wt, 'a.txt'), 3);
  expect(hoursAgo(worktreeActivity(repo, defaultGit)(7))).toBe(3);

  fs.mkdirSync(path.join(wt, 'new dir'));
  fs.writeFileSync(path.join(wt, 'new dir', 'b.txt'), 'b');
  age(path.join(wt, 'new dir', 'b.txt'), 1);
  expect(hoursAgo(worktreeActivity(repo, defaultGit)(7))).toBe(1);
});

test('finds a worktree by its branch, and knows nothing of an issue without one or outside a repo', () => {
  git(repo, 'worktree', 'add', '-q', '-b', 'claude/issue-8-slug', path.join(dir, 'agent-x'));
  const at = worktreeActivity(repo, defaultGit);
  expect(hoursAgo(at(8))).toBe(0);
  expect(at(9)).toBeNull();
  expect(worktreeActivity(dir, defaultGit)(8)).toBeNull();
});
