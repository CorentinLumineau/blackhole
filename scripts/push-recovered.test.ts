import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { defaultGit } from './lib/merged-branch-cleanup.ts';
import { pushRecovered, type RecoveredPushOptions } from './lib/recovered-push.ts';

const BRANCH = 'blackhole/issue-5';
let dir: string;
let remote: string;
let clone: string;
let wt: string;
let scans: string[][];

const git = (cwd: string, ...args: string[]): string => {
  const r = spawnSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { encoding: 'utf-8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
const commit = (cwd: string, name: string): string => {
  fs.writeFileSync(path.join(cwd, name), name);
  git(cwd, 'add', name);
  git(cwd, 'commit', '-qm', name);
  return git(cwd, 'rev-parse', 'HEAD');
};
const open = (base = 'origin/main', branch = BRANCH): void => void git(clone, 'worktree', 'add', '-q', '--no-track', wt, '-b', branch, base);
const push = (over: Partial<RecoveredPushOptions> = {}) =>
  pushRecovered({
    repoRoot: clone, worktree: wt, issue: 5, lane: null, targetBranch: 'main', git: defaultGit,
    scan: (_, base, head) => { scans.push([base, head]); return { code: 0, output: '' }; },
    ...over,
  });
const remoteBranches = (): string[] => git(remote, 'for-each-ref', '--format=%(refname:short) %(objectname)').split('\n').sort();

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'push-recovered-')));
  [remote, clone, wt] = ['remote.git', 'clone', 'wt-5'].map((n) => path.join(dir, n));
  scans = [];
  spawnSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
  spawnSync('git', ['clone', '-q', remote, clone]);
  git(clone, 'switch', '-qc', 'main');
  commit(clone, 'base');
  git(clone, 'push', '-q', 'origin', 'main');
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('pushRecovered', () => {
  test('pushes the worker\'s commits to the issue branch, after a scan of exactly its range', () => {
    open();
    const start = git(wt, 'rev-parse', 'HEAD');
    commit(wt, 'a');
    const head = commit(wt, 'b');
    git(wt, 'tag', '-am', 'x', 'v9');
    git(clone, 'config', 'push.followTags', 'true');
    expect(push()).toEqual({ outcome: 'pushed', branch: BRANCH, sha: head, commits: 2 });
    expect(scans).toEqual([[start, head]]);
    expect(remoteBranches()).toEqual([`${BRANCH} ${head}`, `main ${start}`]);
    expect(push()).toMatchObject({ outcome: 'nothing-to-push', commits: 0 });
  });

  test('goes on after what the remote already holds, and after a merge of the published target', () => {
    open();
    commit(wt, 'a');
    push();
    commit(clone, 'later');
    git(clone, 'push', '-q', 'origin', 'main');
    git(wt, 'merge', '-q', '--no-edit', 'origin/main');
    expect(push()).toMatchObject({ outcome: 'pushed', commits: 1 });
  });

  test.each([
    ['the target branch', 'main', 'main', {}],
    ['a target branch named like the issue', BRANCH, BRANCH, { targetBranch: BRANCH }],
    ['another issue', 'blackhole/issue-50', 'blackhole/issue-50', {}],
    ['another lane', 'cursor/issue-5', 'cursor/issue-5', {}],
    ['a lane that is not the configured one', BRANCH, BRANCH, { lane: 'antigravity' }],
    ['a release branch', 'release/5', 'release/5', {}],
  ])('refuses %s', (_, branch, shown, over) => {
    if (branch === 'main') {
      git(clone, 'switch', '-q', '--detach');
      git(clone, 'worktree', 'add', '-q', wt, 'main');
    } else open('origin/main', branch);
    commit(wt, 'a');
    const was = remoteBranches();
    expect(push(over as Partial<RecoveredPushOptions>)).toEqual({ outcome: 'refused', reason: 'not-the-issue-branch', branch: shown });
    expect(remoteBranches()).toEqual(was);
  });

  test('refuses commits that were already on the branch it was cut from', () => {
    const owners = commit(clone, 'private');
    open('main');
    commit(wt, 'a');
    git(clone, 'switch', '-q', '--detach');
    git(clone, 'branch', '-qf', 'main', 'origin/main');
    expect(push()).toEqual({ outcome: 'refused', reason: 'foreign-commits', branch: BRANCH, detail: owners });
    expect(scans).toEqual([]);
  });

  test('refuses commits merged in from a local branch, and a branch reset onto one', () => {
    open();
    commit(wt, 'a');
    const owners = commit(clone, 'private');
    git(wt, 'merge', '-q', '--no-edit', 'main');
    expect(push()).toMatchObject({ reason: 'foreign-commits', detail: owners });
    git(wt, 'switch', '-qC', BRANCH, 'main');
    commit(wt, 'b');
    expect(push()).toMatchObject({ reason: 'foreign-commits', detail: owners });
  });

  test('refuses when git no longer knows where the branch started', () => {
    open();
    commit(wt, 'a');
    git(clone, 'reflog', 'expire', '--expire=all', '--all');
    expect(push()).toEqual({ outcome: 'refused', reason: 'start-unknown', branch: BRANCH });
  });

  test('refuses a push that would need force', () => {
    open();
    commit(wt, 'a');
    push();
    git(wt, 'commit', '-q', '--amend', '-m', 'rewritten');
    const was = remoteBranches();
    expect(push()).toEqual({ outcome: 'refused', reason: 'not-fast-forward', branch: BRANCH });
    expect(remoteBranches()).toEqual(was);
  });

  test.each([[1, 'secret-found'], [3, 'scan-failed'], [-1, 'scan-failed']])('a scan that exits %d refuses with %s', (code, reason) => {
    open();
    commit(wt, 'a');
    const was = remoteBranches();
    expect(push({ scan: () => ({ code, output: 'why\n' }) })).toEqual({ outcome: 'refused', reason, branch: BRANCH, detail: 'why' } as never);
    expect(remoteBranches()).toEqual(was);
  });

  test('a commit made during the scan is not pushed, and is reported', () => {
    open();
    const head = commit(wt, 'a');
    let later = '';
    expect(push({ scan: () => { later = commit(wt, 'late'); return { code: 0, output: '' }; } })).toEqual({ outcome: 'pushed-behind', reason: 'worktree-moved', branch: BRANCH, sha: head, commits: 1, later: git(wt, 'rev-parse', 'HEAD') });
    expect(git(wt, 'rev-parse', 'HEAD')).toBe(later);
    expect(remoteBranches()).toContain(`${BRANCH} ${head}`);
  });

  test('refuses when a push goes to another remote than the one it was judged against', () => {
    open();
    commit(wt, 'a');
    const other = path.join(dir, 'other.git');
    spawnSync('git', ['init', '-q', '--bare', '-b', 'main', other]);
    git(clone, 'config', 'remote.origin.pushurl', other);
    expect(push()).toEqual({ outcome: 'refused', reason: 'other-push-url', branch: BRANCH });
    git(clone, 'config', '--add', 'remote.origin.pushurl', remote);
    expect(push()).toMatchObject({ reason: 'other-push-url' });
    expect(git(other, 'for-each-ref')).toBe('');
    expect(scans).toEqual([]);
    git(clone, 'config', '--replace-all', 'remote.origin.pushurl', remote);
    expect(push()).toMatchObject({ outcome: 'pushed' });
  });

  test.each([['pushurl'], ['url']])('refuses when remote.origin.%s changes during the scan', (key) => {
    open();
    commit(wt, 'a');
    const other = path.join(dir, 'other.git');
    spawnSync('git', ['init', '-q', '--bare', '-b', 'main', other]);
    const was = remoteBranches();
    expect(push({ scan: () => { git(clone, 'config', `remote.origin.${key}`, other); return { code: 0, output: '' }; } })).toMatchObject({ reason: 'other-push-url' });
    expect(git(other, 'for-each-ref')).toBe('');
    expect(remoteBranches()).toEqual(was);
  });

  test('refuses a worktree git is writing to, a detached one, another clone\'s, and a remote it cannot read', () => {
    open();
    commit(wt, 'a');
    const lock = path.join(git(wt, 'rev-parse', '--absolute-git-dir'), 'index.lock');
    fs.writeFileSync(lock, '');
    expect(push()).toMatchObject({ reason: 'worktree-in-use' });
    fs.rmSync(lock);
    git(clone, 'remote', 'set-url', 'origin', path.join(dir, 'gone'));
    expect(push()).toMatchObject({ reason: 'fetch-failed' });
    git(wt, 'switch', '-q', '--detach');
    expect(push()).toMatchObject({ reason: 'detached-head', branch: null });
    expect(push({ worktree: remote })).toMatchObject({ reason: 'other-clone', branch: null });
  });
});

describe('push-recovered CLI', () => {
  const run = (...args: string[]) => spawnSync('bun', ['run', path.join(import.meta.dir, 'push-recovered.ts'), ...args], { encoding: 'utf-8' });
  const args = () => ['--issue', '5', '--worktree', wt, '--campaign-dir', path.join(clone, '.blackhole')];

  test('needs the word that the worker is stopped', () => {
    open();
    expect(run(...args()).status).toBe(2);
    expect(run(...args(), '--worker-stopped')).toMatchObject({ status: 0, stdout: expect.stringContaining('"nothing-to-push"') });
    expect(run('--worker-stopped', '--issue', '5', '--worktree', 'wt-5', '--campaign-dir', clone).status).toBe(2);
  });

  test('reads the lane and the target branch from the campaign config, and exits 1 on a refusal', () => {
    open();
    commit(wt, 'a');
    fs.mkdirSync(path.join(clone, '.blackhole'));
    fs.writeFileSync(path.join(clone, '.blackhole/config.json'), JSON.stringify({ catchup: { lane: 'antigravity' } }));
    const r = run(...args(), '--worker-stopped');
    expect(r.status).toBe(1);
    expect(JSON.parse(r.stdout)).toEqual({ outcome: 'refused', reason: 'not-the-issue-branch', branch: BRANCH });
  });
});
