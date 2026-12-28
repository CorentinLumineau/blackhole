import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { realDeps } from './peer-campaigns.ts';
import { defaultWorktreeRoot, mainWorktreeTop, resolveWorktreeRoot, run } from './worktree-path.ts';

const git = (cwd: string, ...args: string[]) => {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf-8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
};

const makeClone = (dir: string, config: Record<string, unknown>): string => {
  fs.mkdirSync(path.join(dir, '.blackhole'), { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init');
  fs.writeFileSync(path.join(dir, '.blackhole', 'config.json'), JSON.stringify(config));
  return path.join(dir, '.blackhole');
};

let tmp: string;
beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wt-path-')));
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe('defaultWorktreeRoot', () => {
  test('namespaces by repo slug so two repos never share a root', () => {
    expect(defaultWorktreeRoot('acme/api', '/x/api', '/t')).toBe('/t/blackhole/acme-api');
    expect(defaultWorktreeRoot('me/monorepo', '/x/monorepo', '/t')).not.toBe(defaultWorktreeRoot('acme/api', '/x/api', '/t'));
  });

  test('falls back to the clone directory name and strips unsafe characters', () => {
    expect(defaultWorktreeRoot(undefined, '/x/my repo', '/t')).toBe('/t/blackhole/my-repo');
    expect(defaultWorktreeRoot('../../etc', '/x/r', '/t')).toBe('/t/blackhole/etc');
  });
});

describe('worktree-path run', () => {
  test('an unset scratchpad_dir resolves to a per-repo root, not a shared one', () => {
    const campaign = makeClone(path.join(tmp, 'a'), { repo: 'acme/api' });
    const r = run(['--issue', '12', '--campaign-dir', campaign], tmp);
    expect(r.code).toBe(0);
    expect(r.out).toBe(path.join(tmp, 'blackhole', 'acme-api', 'wt-12'));
  });

  test('an explicit scratchpad_dir wins', () => {
    const campaign = makeClone(path.join(tmp, 'a'), { repo: 'acme/api', scratchpad_dir: path.join(tmp, 'shared') });
    expect(run(['--issue', '12', '--campaign-dir', campaign], tmp).out).toBe(path.join(tmp, 'shared', 'wt-12'));
  });

  test("accepts an existing worktree of this clone", () => {
    const campaign = makeClone(path.join(tmp, 'a'), { scratchpad_dir: path.join(tmp, 'shared') });
    git(path.join(tmp, 'a'), 'worktree', 'add', '-q', path.join(tmp, 'shared', 'wt-12'), '-b', 'blackhole/issue-12');
    expect(run(['--issue', '12', '--campaign-dir', campaign], tmp).code).toBe(0);
  });

  test('--branch and --base print how to open it; one without the other is a usage error', () => {
    const campaign = makeClone(path.join(tmp, 'a'), { scratchpad_dir: path.join(tmp, 'shared') });
    const at = (...args: string[]) => run(['--issue', '12', '--campaign-dir', campaign, ...args], tmp);
    const wt = path.join(tmp, 'shared', 'wt-12');
    const r = at('--branch', 'blackhole/issue-12', '--base', 'main');
    expect(JSON.parse(r.out ?? '')).toEqual({ path: wt, branch: 'blackhole/issue-12', from: 'base', args: ['worktree', 'add', '--no-track', '-b', 'blackhole/issue-12', wt, 'main'] });
    expect(at('--branch', 'blackhole/issue-12', '--base', 'nope')).toMatchObject({ code: 1 });
    expect(at('--branch', 'blackhole/issue-12').code).toBe(2);
    expect(at('--fresh').code).toBe(2);
  });

  test("refuses another repo's worktree at the same path", () => {
    const shared = path.join(tmp, 'shared');
    const mine = makeClone(path.join(tmp, 'a'), { scratchpad_dir: shared });
    makeClone(path.join(tmp, 'b'), { scratchpad_dir: shared });
    git(path.join(tmp, 'b'), 'worktree', 'add', '-q', path.join(shared, 'wt-12'), '-b', 'blackhole/issue-12');
    const r = run(['--issue', '12', '--campaign-dir', mine], tmp);
    expect(r.code).toBe(1);
    expect(r.err).toContain('belongs to another clone');
  });

  test('refuses a non-empty directory that is not a git checkout', () => {
    const shared = path.join(tmp, 'shared');
    const campaign = makeClone(path.join(tmp, 'a'), { scratchpad_dir: shared });
    fs.mkdirSync(path.join(shared, 'wt-12'), { recursive: true });
    fs.writeFileSync(path.join(shared, 'wt-12', 'f'), 'x');
    expect(run(['--issue', '12', '--campaign-dir', campaign], tmp).code).toBe(1);
  });

  test.each([
    ['plain directory', false],
    ['directory with an empty .git', true],
  ])('refuses a non-empty %s inside this repo', (_, hasEmptyGitDir) => {
    const campaign = makeClone(path.join(tmp, 'a'), { scratchpad_dir: '.blackhole/.tmp' });
    const wt = path.join(campaign, '.tmp', 'wt-12');
    fs.mkdirSync(wt, { recursive: true });
    fs.writeFileSync(path.join(wt, 'f'), 'x');
    if (hasEmptyGitDir) fs.mkdirSync(path.join(wt, '.git'));
    const r = run(['--issue', '12', '--campaign-dir', campaign], tmp);
    expect(r).toMatchObject({ code: 1, err: expect.stringContaining('not a git checkout') });
  });

  test('refuses a file at the worktree path', () => {
    const shared = path.join(tmp, 'shared');
    const campaign = makeClone(path.join(tmp, 'a'), { scratchpad_dir: shared });
    fs.mkdirSync(shared);
    fs.writeFileSync(path.join(shared, 'wt-12'), 'x');
    const r = run(['--issue', '12', '--campaign-dir', campaign], tmp);
    expect(r).toMatchObject({ code: 1, err: expect.stringContaining('not a directory') });
  });

  test('resolveWorktreeRoot resolves scratchpad_dir against the clone top', () => {
    expect(resolveWorktreeRoot({ scratchpad_dir: 'scratch' }, '/r/clone/.blackhole', '/t')).toBe(path.resolve('/r/clone', 'scratch'));
  });

  test('resolveWorktreeRoot falls back to the per-repo default', () => {
    expect(resolveWorktreeRoot({ repo: 'o/n' }, '/r/clone/.blackhole', '/t')).toBe(path.join('/t', 'blackhole', 'o-n'));
    expect(resolveWorktreeRoot({ scratchpad_dir: '  ' }, '/r/clone/.blackhole', '/t')).toBe(path.join('/t', 'blackhole', 'clone'));
  });

  test('resolveWorktreeRoot anchors a relative scratchpad_dir on the main worktree when given one', () => {
    expect(resolveWorktreeRoot({ scratchpad_dir: 'scratch' }, '/r/main/s1/.blackhole', '/t', '/r/main')).toBe(path.resolve('/r/main', 'scratch'));
    expect(resolveWorktreeRoot({ scratchpad_dir: '/abs/scratch' }, '/r/main/s1/.blackhole', '/t', '/r/main')).toBe('/abs/scratch');
    expect(resolveWorktreeRoot({ repo: 'o/n' }, '/r/main/s1/.blackhole', '/t', '/r/main')).toBe(path.join('/t', 'blackhole', 'o-n'));
    expect(resolveWorktreeRoot({ scratchpad_dir: 'scratch' }, '/r/clone/.blackhole', '/t', null)).toBe(path.resolve('/r/clone', 'scratch'));
  });

  test('a campaign run from a linked worktree gets a wt path outside it; the main clone is unchanged', () => {
    const main = path.join(tmp, 'main');
    const mainCampaign = makeClone(main, { scratchpad_dir: '.blackhole/.tmp' });
    const linked = path.join(tmp, 'main-s1');
    git(main, 'worktree', 'add', '-q', linked, '-b', 'session-1');
    fs.mkdirSync(path.join(linked, '.blackhole'), { recursive: true });
    fs.copyFileSync(path.join(mainCampaign, 'config.json'), path.join(linked, '.blackhole', 'config.json'));

    const fromLinked = run(['--issue', '12', '--campaign-dir', path.join(linked, '.blackhole')], tmp);
    expect(fromLinked).toEqual({ code: 0, out: path.join(main, '.blackhole', '.tmp', 'wt-12') });
    expect(run(['--issue', '12', '--campaign-dir', mainCampaign], tmp).out).toBe(path.join(main, '.blackhole', '.tmp', 'wt-12'));
    expect(mainWorktreeTop(main, realDeps.git)).toBeNull();
  });

  test('usage errors exit 2', () => {
    expect(run([], tmp).code).toBe(2);
    expect(run(['--issue', 'x'], tmp).code).toBe(2);
  });
});
