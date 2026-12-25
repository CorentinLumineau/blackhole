import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { defaultGit, type GitRunner } from './lib/merged-branch-cleanup.ts';
import { run } from './review-worktree.ts';

const HOOKS = ['post-checkout', 'post-index-change', 'pre-commit', 'reference-transaction'];

let tmp: string;
let repo: string;
const git = (cwd: string, ...args: string[]): string => {
  const r = defaultGit(cwd, ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args]);
  if (!r.ok) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
/** The hooks that ran since the last call. */
const ran = (): string[] => {
  const log = path.join(tmp, 'ran');
  const names = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean) : [];
  fs.rmSync(log, { force: true });
  return [...new Set(names)].sort();
};
const at = (name: string): string => path.join(tmp, name);
const checkout = (name: string, over: string[] = [], runner?: GitRunner) => run(['--repo', repo, '--commit', 'pr', '--path', at(name), ...over], runner);
const work = (dir: string): void => {
  git(dir, 'status');
  fs.writeFileSync(path.join(dir, 'new.txt'), 'x');
  git(dir, 'add', 'new.txt');
  git(dir, 'commit', '-q', '-m', 'work');
  git(dir, 'checkout', '-q', '--detach', 'main');
};

// `main` has no hook file. The branch `pr` brings four, in the directory that `core.hooksPath` names.
beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'review-wt-')));
  repo = path.join(tmp, 'repo');
  fs.mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'init');
  git(repo, 'checkout', '-q', '-b', 'pr');
  fs.mkdirSync(path.join(repo, '.husky'));
  for (const hook of HOOKS) fs.writeFileSync(path.join(repo, '.husky', hook), `#!/bin/sh\necho ${hook} >> '${path.join(tmp, 'ran')}'\n`, { mode: 0o755 });
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'hooks');
  git(repo, 'checkout', '-q', 'main');
  git(repo, 'config', 'core.hooksPath', '.husky');
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe('review-worktree', () => {
  test('no hook of the branch runs while the checkout is created or while git works in it', () => {
    git(repo, 'worktree', 'add', '-q', '--detach', at('plain'), 'pr');
    // The control: a plain checkout runs them.
    expect(ran()).toEqual(expect.arrayContaining(['post-index-change', 'reference-transaction']));

    expect(checkout('review')).toEqual({ code: 0, out: at('review') });
    expect(git(at('review'), 'rev-parse', 'HEAD')).toBe(git(repo, 'rev-parse', 'pr'));
    expect(fs.existsSync(path.join(at('review'), '.husky', 'pre-commit'))).toBe(true);
    work(at('review'));
    expect(ran()).toEqual([]);
  });

  test('neither a hook nor a file monitor that the config names runs from the branch', () => {
    git(repo, 'config', '--unset', 'core.hooksPath');
    git(repo, 'config', 'core.fsmonitor', '.husky/pre-commit');
    git(repo, 'config', 'hook.my.lint.command', './.husky/post-checkout');
    for (const event of ['post-checkout', 'pre-commit']) git(repo, 'config', '--add', 'hook.my.lint.event', event);
    git(repo, 'worktree', 'add', '-q', '--detach', at('plain'), 'pr');
    git(at('plain'), 'status');
    // The control: the monitor is the `pre-commit` file here. A git without hooks in its config ignores the other one.
    expect(ran()).toContain('pre-commit');

    expect(checkout('review').code).toBe(0);
    work(at('review'));
    expect(ran()).toEqual([]);
    expect(git(at('review'), 'config', 'hook.my.lint.enabled')).toBe('false');
    git(at('plain'), 'status');
    expect(ran()).toContain('pre-commit');
  });

  test.each(['a=b', 'a.b', 'AbC', 'a b', 'a"b'])('a configured hook named %p runs neither at the creation nor later, also when only linked worktrees include it', (name) => {
    git(repo, 'config', '--unset', 'core.hooksPath');
    const included = at('linked.conf');
    git(repo, 'config', '-f', included, `hook.${name}.command`, './.husky/post-checkout');
    for (const event of ['post-checkout', 'pre-commit']) git(repo, 'config', '-f', included, '--add', `hook.${name}.event`, event);
    for (const [i, key] of ['include.path', `includeIf.gitdir:${repo}/.git/worktrees/.path`].entries()) {
      git(repo, 'config', key, included);
      expect(checkout(`review${i}`).code).toBe(0);
      expect(fs.existsSync(path.join(at(`review${i}`), '.husky', 'pre-commit'))).toBe(true);
      expect(git(at(`review${i}`), 'status', '--porcelain')).toBe('');
      work(at(`review${i}`));
      expect(ran()).toEqual([]);
      git(repo, 'config', '--unset', key);
    }
  });

  test("the person's checkouts and a worker's worktree keep their hooks", () => {
    git(repo, 'worktree', 'add', '-q', '-b', 'before', at('before'), 'pr');
    expect(checkout('review').code).toBe(0);
    ran();
    git(repo, 'worktree', 'add', '-q', '-b', 'after', at('after'), 'pr');
    expect(ran()).toContain('post-index-change');
    for (const dir of ['before', 'after']) {
      work(at(dir));
      expect(ran()).toContain('pre-commit');
    }
    git(repo, 'checkout', '-q', 'pr');
    ran();
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'mine');
    expect(ran()).toContain('pre-commit');
    expect(git(repo, 'config', 'core.hooksPath')).toBe('.husky');
  });

  test('the checkout is removed like any other, and a second one can be made', () => {
    checkout('review');
    git(repo, 'worktree', 'remove', at('review'));
    expect(checkout('review').code).toBe(0);
    expect(ran()).toEqual([]);
  });

  test.each([
    ['core.bare', 'true', false],
    ['core.worktree', '..', false],
    ['core.bare', 'true', true],
    ['core.worktree', '..', true],
  ])('a repository that shares %s=%s with its worktrees is refused, and its config stays (worktree config on: %p)', (key, value, on) => {
    if (on) git(repo, 'config', 'extensions.worktreeConfig', 'true');
    git(repo, 'config', key, value);
    const before = fs.readFileSync(path.join(repo, '.git', 'config'), 'utf8');
    const r = checkout('review');
    expect(r.code).toBe(1);
    expect(r.err).toContain(key);
    expect(fs.readFileSync(path.join(repo, '.git', 'config'), 'utf8')).toBe(before);
    expect(fs.existsSync(at('review'))).toBe(false);
  });

  test('a bare clone that keeps core.bare in its own worktree config is accepted', () => {
    git(tmp, 'clone', '-q', '--bare', repo, at('bare.git'));
    git(at('bare.git'), 'config', 'extensions.worktreeConfig', 'true');
    git(at('bare.git'), 'config', '--unset', 'core.bare');
    git(at('bare.git'), 'config', '--worktree', 'core.bare', 'true');
    ran();
    expect(checkout('review', ['--repo', at('bare.git')])).toEqual({ code: 0, out: at('review') });
    expect(git(at('review'), 'status', '--porcelain')).toBe('');
    expect(ran()).toEqual([]);
  });

  test('a checkout whose hooks could not be turned off does not stay', () => {
    const r = checkout('review', [], (cwd, args) => (args.includes('--worktree') ? { ok: false, code: 1, stdout: '', stderr: 'denied' } : defaultGit(cwd, args)));
    expect(r).toEqual({ code: 1, err: expect.stringContaining('denied') });
    expect(fs.existsSync(at('review'))).toBe(false);
    expect(ran()).toEqual([]);
  });

  test('a config that wins over the one of the worktree is refused before a file of the branch is written', () => {
    const included = at('own.conf');
    git(repo, 'config', '-f', included, 'core.hooksPath', '.husky');
    git(repo, 'config', 'extensions.worktreeConfig', 'true');
    git(repo, 'config', '--worktree', 'core.sparseCheckout', 'false');
    git(repo, 'config', '--worktree', 'include.path', included);
    expect(checkout('review')).toEqual({ code: 1, err: expect.stringContaining('core.hooksPath stays on') });
    expect(fs.existsSync(at('review'))).toBe(false);
    expect(ran()).toEqual([]);
  });

  test('a repository that recurses into its submodules gets the same checkout as a plain one', () => {
    git(tmp, 'init', '-q', '-b', 'main', at('sub'));
    git(at('sub'), 'commit', '-q', '--allow-empty', '-m', 'sub');
    git(repo, 'checkout', '-q', 'pr');
    git(repo, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', at('sub'), 'sub');
    git(repo, 'commit', '-q', '-m', 'submodule');
    git(repo, 'checkout', '-q', 'main');
    git(repo, 'config', 'submodule.recurse', 'true');
    git(repo, 'worktree', 'add', '-q', '--detach', at('plain'), 'pr');
    ran();
    expect(checkout('review')).toEqual({ code: 0, out: at('review') });
    expect(git(at('review'), 'status', '--porcelain')).toBe('');
    expect(fs.readdirSync(at('review')).sort()).toEqual(fs.readdirSync(at('plain')).sort());
    expect(ran()).toEqual([]);
  });

  test('a checkout whose files could not be written does not stay', () => {
    const r = checkout('review', [], (cwd, args) => (args.includes('reset') ? { ok: false, code: 1, stdout: '', stderr: 'disk full' } : defaultGit(cwd, args)));
    expect(r).toEqual({ code: 1, err: expect.stringContaining('disk full') });
    expect(fs.existsSync(at('review'))).toBe(false);
  });

  test('an unknown commit is refused with the message of git', () => {
    expect(checkout('review', ['--commit', 'nope'])).toEqual({ code: 1, err: expect.stringContaining('nope') });
  });

  test.each([
    ['a relative path', ['--path', 'wt']],
    ['a relative repository', ['--repo', '.']],
    ['a commit that reads as a flag', ['--commit', '-f']],
    ['an unknown flag', ['--branch', 'x']],
  ])('%s is a usage error', (_name, over) => {
    expect(checkout('review', over).code).toBe(2);
  });
});

const root = path.join(import.meta.dir, '..');
test.each(['agents/reviewer.md', 'references/phase-review.md', 'references/merge-conflict-protocol.md', 'references/gate-modules/11-promote-review-artifact.md'])(
  'src/%s opens the head of a pull request with this script, never by hand',
  (file) => {
    const text = fs.readFileSync(path.join(root, 'src', file), 'utf8');
    expect(text).toContain('scripts/review-worktree.ts');
    expect(text).not.toMatch(/worktree add --detach/);
  },
);
