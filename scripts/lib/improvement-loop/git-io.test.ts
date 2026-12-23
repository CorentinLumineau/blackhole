import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from '../fs.ts';
import { runGit } from '../test-fixtures.ts';
import { METRIC, commit, debt, git, write } from './fixture-repo.ts';
import { gitIo, type GitIo } from './git-io.ts';
import type { LoopManifest } from './manifest.ts';

let repo: string;
let base: string;
let head: string;
let io: GitIo | undefined;

const manifest = (over: Partial<LoopManifest> = {}): LoopManifest =>
  ({ metric_cmd: METRIC, runs: 3, max_budget: { attempts: 1, minutes: 1 }, ...over }) as LoopManifest;

beforeEach(() => {
  repo = makeTempDir('bh-git-io');
  runGit(repo, ['init', '--quiet', '-b', 'main']);
  write(repo, 'debt.txt', debt(10));
  write(repo, 'noisy', '');
  write(repo, 'loops/a.json', '{}');
  write(repo, 'loops/deep/b.json', '{}');
  base = commit(repo, 'base');
  runGit(repo, ['checkout', '--quiet', '-b', 'work']);
  write(repo, 'debt.txt', debt(7));
  fs.renameSync(path.join(repo, 'loops/a.json'), path.join(repo, 'loops/é.json'));
  head = commit(repo, 'head');
  runGit(repo, ['checkout', '--quiet', 'main']);
  write(repo, 'other.txt', 'x');
  commit(repo, 'main moved');
});
afterEach(() => {
  io?.dispose();
  io = undefined;
  fs.rmSync(repo, { recursive: true, force: true });
});

const worktrees = (): number => git(repo, 'worktree', 'list').split('\n').length;

describe('gitIo', () => {
  it('takes base as the merge-base of the two revisions', () => {
    io = gitIo(repo, 'main', 'work');
    expect(io.sha).toEqual({ base, head });
  });

  it('refuses a revision that does not exist', () => {
    expect(() => gitIo(repo, 'main', 'nope')).toThrow(/^git rev-parse failed: /);
  });

  it('lists, reads and diffs each side without a checkout', () => {
    io = gitIo(repo, 'main', 'work');
    expect(io.list('base', 'loops').sort()).toEqual(['a.json', 'deep']);
    expect(io.list('head', 'loops').sort()).toEqual(['deep', 'é.json']);
    expect(io.read('base', 'debt.txt')).toBe(debt(10));
    expect(io.read('head', 'debt.txt')).toBe(debt(7));
    expect(io.read('head', 'absent.txt')).toBe('');
    expect(io.nameStatus().trim().split('\n').sort()).toEqual(['M\tdebt.txt', 'R100\tloops/a.json\tloops/é.json']);
    expect(io.diff()).toContain('-x\n-x\n-x\n');
    expect(worktrees()).toBe(1);
  });

  it('measures the median of the runs in a worktree of each side', () => {
    io = gitIo(repo, 'main', 'work');
    expect(io.measure('base', manifest())).toEqual({ value: 10, method_version: '1.0.0' });
    expect(io.measure('head', manifest())).toEqual({ value: 7, method_version: '1.0.0' });
    expect(worktrees()).toBe(3);
  });

  it('runs setup_cmd once per side and command', () => {
    io = gitIo(repo, 'main', 'work');
    const m = manifest({ setup_cmd: 'echo s >> setup.log', metric_cmd: `[ "$(wc -l < setup.log)" -eq 1 ] || exit 3\n${METRIC}` });
    expect(io.measure('head', m).value).toBe(7);
    expect(io.guard(m, 'test "$(wc -l < setup.log)" -eq 1')).toBe(0);
  });

  it('reports a failing setup_cmd and metric_cmd with their stderr', () => {
    io = gitIo(repo, 'main', 'work');
    expect(() => io!.measure('base', manifest({ setup_cmd: 'echo broke >&2; exit 1' }))).toThrow('setup_cmd failed on base: broke');
    expect(() => io!.measure('head', manifest({ metric_cmd: 'echo nope >&2; exit 2' }))).toThrow('metric_cmd failed on head: nope');
  });

  it.each([
    ['not json', 'echo hello', 'metric_cmd printed no JSON envelope on head'],
    ['null', 'echo null', 'metric_cmd envelope on head needs metric_id'],
    ['a text value', `echo '{"metric_id":"d","method_version":"1","value":"3"}'`, 'needs metric_id, commit_sha, method_version and a numeric value'],
    ['another commit', `echo '{"metric_id":"d","commit_sha":"abc","method_version":"1","value":3}'`, 'metric_cmd measured abc on head, expected '],
  ])('rejects an envelope that is %s', (_name, metric_cmd, message) => {
    io = gitIo(repo, 'main', 'work');
    expect(() => io!.measure('head', manifest({ metric_cmd }))).toThrow(message);
  });

  it('returns the guard exit status, run in the head worktree', () => {
    io = gitIo(repo, 'main', 'work');
    expect(io.guard(manifest(), 'test "$(git rev-parse HEAD)" = ' + head)).toBe(0);
    expect(io.guard(manifest(), 'exit 4')).toBe(4);
  });

  it('removes every worktree on dispose', () => {
    const made = gitIo(repo, 'main', 'work');
    made.guard(manifest(), 'true');
    expect(worktrees()).toBe(2);
    made.dispose();
    expect(worktrees()).toBe(1);
  });

  it('says what it left behind when a directory cannot be removed', () => {
    const made = gitIo(repo, 'main', 'work');
    made.guard(manifest(), 'true');
    const rm = spyOn(fs, 'rmSync').mockImplementationOnce(() => {
      throw new Error('busy');
    });
    const log = spyOn(console, 'error').mockImplementation(() => {});
    try {
      made.dispose();
      expect(log.mock.calls.map((c) => String(c[0]))).toEqual([expect.stringMatching(/^improvement-loop: left .*head behind: busy$/)]);
    } finally {
      rm.mockRestore();
      log.mockRestore();
    }
  });
});
