import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  defaultGit,
  fetchRemoteHeads,
  indexWorktreesByBranch,
  parseLocalBranches,
  parseLsRemoteHeads,
  parseWorktreeList,
  safeRealpath,
  type GitRun,
  type GitRunner,
} from './git-worktree-refs.ts';
import * as cleanupBarrel from './merged-branch-cleanup.ts';

const SHA_A = '1111111111111111111111111111111111111111';
const SHA_B = '2222222222222222222222222222222222222222';

const ok = (stdout = ''): GitRun => ({ ok: true, code: 0, stdout, stderr: '' });
const fail = (stderr = '', code = 1): GitRun => ({ ok: false, code, stdout: '', stderr });

describe('parseWorktreeList', () => {
  test('parses main, linked, bare, detached, and locked stanzas', () => {
    const raw = [
      'worktree /bare.git',
      'bare',
      '',
      'worktree /wt/wt-1',
      `HEAD ${SHA_A}`,
      'branch refs/heads/antigravity/issue-1',
      'locked',
      '',
      'worktree /wt/wt-2',
      `HEAD ${SHA_B}`,
      'detached',
      'locked claimed by session',
      '',
    ].join('\r\n');

    expect(parseWorktreeList(raw)).toEqual([
      { path: '/bare.git', bare: true },
      { path: '/wt/wt-1', head: SHA_A, branch: 'antigravity/issue-1', locked: true },
      { path: '/wt/wt-2', head: SHA_B, locked: true },
    ]);
  });

  test('handles adjacent worktree stanzas without blank separator and ignores empty input', () => {
    expect(parseWorktreeList('')).toEqual([]);
    expect(parseWorktreeList('worktree /a\nworktree /b\nHEAD ' + SHA_A)).toEqual([
      { path: '/a' },
      { path: '/b', head: SHA_A },
    ]);
  });

  test('indexWorktreesByBranch keeps first worktree per branch and skips detached entries', () => {
    const map = indexWorktreesByBranch([
      { path: '/detached' },
      { path: '/wt-1', branch: 'main' },
      { path: '/wt-2', branch: 'main' },
      { path: '/wt-3', branch: 'antigravity/issue-1' },
    ]);
    expect(map.get('main')).toEqual({ path: '/wt-1', branch: 'main' });
    expect(map.get('antigravity/issue-1')).toEqual({ path: '/wt-3', branch: 'antigravity/issue-1' });
    expect(map.size).toBe(2);
  });
});

describe('parseLocalBranches', () => {
  test('parses branch|sha rows and ignores malformed or empty-branch lines', () => {
    const raw = `main|${SHA_A}\r\n|${SHA_B}\r\nmalformed-line\r\nfeat/pipe|name|${SHA_B}\r\n\r\n`;
    expect(parseLocalBranches(raw)).toEqual([
      { branch: 'main', sha: SHA_A },
      { branch: 'feat/pipe|name', sha: SHA_B },
    ]);
  });
});

describe('parseLsRemoteHeads', () => {
  test('extracts refs/heads/* entries and ignores tags or blank lines', () => {
    const raw = [
      `${SHA_A}\trefs/heads/antigravity/issue-10`,
      `${SHA_B}\trefs/tags/v1.0.0`,
      '',
      `${SHA_B} refs/heads/antigravity/issue-11`,
    ].join('\r\n');
    expect(parseLsRemoteHeads(raw)).toEqual(
      new Map([
        ['antigravity/issue-10', SHA_A],
        ['antigravity/issue-11', SHA_B],
      ]),
    );
  });
});

describe('fetchRemoteHeads', () => {
  test('makes zero git calls for empty branch list', () => {
    const calls: string[][] = [];
    const git: GitRunner = (_cwd, args) => {
      calls.push(args);
      return ok('');
    };
    expect(fetchRemoteHeads([], 'origin', '/repo', git)).toEqual(new Map());
    expect(calls).toEqual([]);
  });

  test('chunks branches in batches of 100 and marks missing branches as sha: null', () => {
    const branches = Array.from({ length: 102 }, (_, i) => `lane/issue-${i}`);
    const calls: string[][] = [];
    const git: GitRunner = (_cwd, args) => {
      calls.push(args);
      if (calls.length === 1) return ok(`${SHA_A}\trefs/heads/lane/issue-0\n`);
      return ok(`${SHA_B}\trefs/heads/lane/issue-101\n`);
    };

    const res = fetchRemoteHeads(branches, 'upstream', '/repo', git);
    expect(calls).toHaveLength(2);
    expect(calls[0].slice(0, 3)).toEqual(['ls-remote', '--heads', 'upstream']);
    expect(calls[0].slice(3)).toHaveLength(100);
    expect(calls[1].slice(3)).toHaveLength(2);
    expect(res.get('lane/issue-0')).toEqual({ ok: true, sha: SHA_A });
    expect(res.get('lane/issue-1')).toEqual({ ok: true, sha: null });
    expect(res.get('lane/issue-101')).toEqual({ ok: true, sha: SHA_B });
  });

  test('propagates git failure reason (or fallback) to every branch in a failed chunk', () => {
    const git: GitRunner = () => fail('   ');
    const res = fetchRemoteHeads(['a', 'b'], 'origin', '/repo', git);
    expect(res.get('a')).toEqual({ ok: false, reason: 'ls-remote-failed' });
    expect(res.get('b')).toEqual({ ok: false, reason: 'ls-remote-failed' });
  });
});

describe('safeRealpath & defaultGit', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  test('safeRealpath resolves symlinks and falls back to path.resolve for missing paths', () => {
    const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), 'gwr-')));
    dirs.push(tmp);
    const target = path.join(tmp, 'target.txt');
    const link = path.join(tmp, 'link.txt');
    writeFileSync(target, 'hi');
    symlinkSync(target, link);

    expect(safeRealpath(link)).toBe(target);
    const missing = path.join(tmp, 'does-not-exist', '..', 'ghost');
    expect(safeRealpath(missing)).toBe(path.resolve(missing));
  });

  test('defaultGit runs git in cwd and strips inherited GIT_DIR', () => {
    const prev = process.env.GIT_DIR;
    process.env.GIT_DIR = '/nonexistent/git-dir';
    try {
      const res = defaultGit(process.cwd(), ['--version']);
      expect(res.ok).toBe(true);
      expect(res.stdout).toContain('git version');
    } finally {
      if (prev === undefined) delete process.env.GIT_DIR;
      else process.env.GIT_DIR = prev;
    }
  });
});

describe('barrel re-export parity', () => {
  test('merged-branch-cleanup re-exports identical git-worktree-refs runtime symbols', () => {
    expect(cleanupBarrel.defaultGit).toBe(defaultGit);
    expect(cleanupBarrel.safeRealpath).toBe(safeRealpath);
    expect(cleanupBarrel.parseWorktreeList).toBe(parseWorktreeList);
    expect(cleanupBarrel.parseLocalBranches).toBe(parseLocalBranches);
    expect(cleanupBarrel.parseLsRemoteHeads).toBe(parseLsRemoteHeads);
  });
});
