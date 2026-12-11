import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { runClaim, UsageError, type GitRunner } from './claim.ts';
import type { ForgeAdapter } from './lib/forge-adapter/types.ts';

let dir: string;
const writeConfig = (extra: Record<string, unknown> = {}): void => fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ repo: 'o/r', forge: 'github', ...extra }));
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claim-'));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const fakeAdapter = (verdict: Record<string, unknown> = { verdict: 'CLAIMED' }) => {
  const calls: unknown[][] = [];
  const adapter = {
    claim: async (...args: unknown[]) => (calls.push(['claim', ...args]), verdict),
    release: async (...args: unknown[]) => (calls.push(['release', ...args]), { verdict: 'RELEASED' }),
    viewerLogin: async () => 'me',
  } as unknown as ForgeAdapter;
  return { adapter, calls };
};
const args = (...extra: string[]) => ['--campaign-dir', dir, ...extra];
const writeQueue = (issues: Record<string, unknown>): void => fs.writeFileSync(path.join(dir, 'queue.json'), JSON.stringify({ issues }));
const noGit: GitRunner = () => null;
const refsGit = (...lines: string[]): GitRunner => (_cwd, a) => (a[0] === 'for-each-ref' ? lines.join('\n') : null);

describe('runClaim', () => {
  test('no lane and no repo prints SKIP, probed false, and never calls the forge', async () => {
    writeConfig({ repo: undefined });
    const f = fakeAdapter();
    expect(await runClaim(args('--claim', '12'), { adapter: f.adapter, git: noGit })).toEqual({ verdict: 'SKIP', reason: 'no lane configured', probed: false });
    expect(f.calls).toEqual([]);
  });

  test('no lane and a clear probe prints SKIP, probed true, with a probe-only claim and no viewer read', async () => {
    writeConfig();
    const f = fakeAdapter({ verdict: 'CLEAR' });
    expect(await runClaim(args('--claim', '12', '--now', '5'), { adapter: f.adapter, git: noGit })).toEqual({ verdict: 'SKIP', reason: 'no lane configured', probed: true });
    expect(f.calls).toEqual([['claim', 12, '', '', { leaseHours: 24, now: 5, guard: { probeOnly: true, hasOwnPr: false, branches: [], ownBranch: null } }]]);
  });

  test('no lane and an open PR prints HELD', async () => {
    writeConfig();
    const f = fakeAdapter({ verdict: 'HELD', held_by: 'open-pr' });
    expect(await runClaim(args('--claim', '12'), { adapter: f.adapter, git: noGit })).toEqual({ verdict: 'HELD', held_by: 'open-pr', issue: 12, lane: null });
  });

  test('the queue entry and remote refs feed the guard', async () => {
    writeConfig({ catchup: { lane: 'acct-a' } });
    writeQueue({ '12': { pr: 40 }, '13': {} });
    const f = fakeAdapter();
    const git = refsGit('origin/cursor/issue-12\t2026-11-17T11:00:00Z', 'origin/main\t2026-11-17T11:00:00Z', 'garbage');
    await runClaim(args('--claim', '12', '--now', '5'), { adapter: f.adapter, git });
    expect((f.calls[0][4] as { guard: unknown }).guard).toEqual({ hasOwnPr: true, branches: [{ ref: 'origin/cursor/issue-12', committedAt: '2026-11-17T11:00:00Z' }, { ref: 'origin/main', committedAt: '2026-11-17T11:00:00Z' }], ownBranch: null });
  });

  test('ownBranch is the current branch of the entry worktree', async () => {
    writeConfig({ catchup: { lane: 'acct-a' } });
    writeQueue({ '12': { worktree: dir } });
    const f = fakeAdapter();
    const git: GitRunner = (cwd, a) => (a[0] === 'rev-parse' && cwd === dir ? 'acct-a/issue-12\n' : null);
    await runClaim(args('--claim', '12'), { adapter: f.adapter, git });
    expect((f.calls[0][4] as { guard: { ownBranch: string } }).guard.ownBranch).toBe('acct-a/issue-12');
  });

  test('a live adoption marker sets guard.adopted; an inert one does not', async () => {
    writeConfig({ catchup: { lane: 'acct-a' } });
    writeQueue({ '12': { pr: 40, adopted: { pr: 40, head_ref: 'cursor/issue-12', at: 'x', stage: 'plan' } }, '13': { pr: 41, adopted: { pr: 40, head_ref: 'c/issue-13', at: 'x', stage: 'plan' } } });
    const f = fakeAdapter();
    await runClaim(args('--claim', '12'), { adapter: f.adapter, git: noGit });
    await runClaim(args('--claim', '13'), { adapter: f.adapter, git: noGit });
    expect((f.calls[0][4] as { guard: { adopted?: boolean } }).guard.adopted).toBe(true);
    expect((f.calls[1][4] as { guard: { adopted?: boolean } }).guard.adopted).toBeUndefined();
  });

  test('the remote refs are read in the repo that owns the campaign dir', async () => {
    writeConfig({ catchup: { lane: 'acct-a' } });
    const f = fakeAdapter();
    const cwds: string[] = [];
    await runClaim(args('--claim', '12'), { adapter: f.adapter, git: (cwd, a) => (a[0] === 'for-each-ref' ? (cwds.push(cwd), '') : null) });
    expect(cwds).toEqual([path.dirname(dir)]);
  });

  test('claim with the configured lane calls claim and prints the verdict', async () => {
    writeConfig({ catchup: { lane: 'acct-a', claim_lease_hours: 6 } });
    const f = fakeAdapter();
    expect(await runClaim(args('--claim', '12', '--now', '5'), { adapter: f.adapter, git: noGit })).toEqual({ verdict: 'CLAIMED', issue: 12, lane: 'acct-a', user: 'me' });
    expect(f.calls).toEqual([['claim', 12, 'acct-a', 'me', { leaseHours: 24, now: 5, guard: { hasOwnPr: false, branches: [], ownBranch: null } }]]);
  });

  test('--lease-hours overrides the fixed lease for one call', async () => {
    writeConfig({ catchup: { lane: 'acct-a' } });
    const f = fakeAdapter();
    await runClaim(args('--claim', '12', '--now', '5', '--lease-hours', '6'), { adapter: f.adapter, git: noGit });
    expect(f.calls).toEqual([['claim', 12, 'acct-a', 'me', { leaseHours: 6, now: 5, guard: { hasOwnPr: false, branches: [], ownBranch: null } }]]);
  });

  test('HELD prints held_by', async () => {
    writeConfig({ catchup: { lane: 'acct-a' } });
    const f = fakeAdapter({ verdict: 'HELD', held_by: 'acct-b' });
    expect(await runClaim(args('--claim', '12'), { adapter: f.adapter, git: noGit })).toMatchObject({ verdict: 'HELD', held_by: 'acct-b' });
  });

  test('--lane beats the config and --user skips viewerLogin', async () => {
    writeConfig({ catchup: { lane: 'acct-a' } });
    const f = fakeAdapter();
    await runClaim(args('--claim', '12', '--lane', 'acct-z', '--user', 'them'), { adapter: f.adapter, git: noGit });
    expect(f.calls[0].slice(0, 4)).toEqual(['claim', 12, 'acct-z', 'them']);
  });

  test('release calls release', async () => {
    writeConfig({ catchup: { lane: 'acct-a' } });
    const f = fakeAdapter();
    expect(await runClaim(args('--release', '12'), { adapter: f.adapter, git: noGit })).toEqual({ verdict: 'RELEASED', issue: 12, lane: 'acct-a' });
    expect(f.calls).toEqual([['release', 12, 'acct-a']]);
  });

  test.each([
    [[]],
    [['--claim', '1', '--release', '2']],
    [['--claim', 'abc']],
    [['--claim', '1', '--nope', 'x']],
    [['--claim', '1', '--lane', 'Bad Lane']],
  ])('bad usage %p is a UsageError', async (extra) => {
    writeConfig({ catchup: { lane: 'acct-a' } });
    await expect(runClaim(args(...extra), { adapter: fakeAdapter().adapter, git: noGit })).rejects.toBeInstanceOf(UsageError);
  });

  test('a forge read failure with no lane rejects, so nothing is dispatched', async () => {
    writeConfig();
    const adapter = { claim: async () => { throw new Error('gh down'); } } as unknown as ForgeAdapter;
    await expect(runClaim(args('--claim', '1'), { adapter, git: noGit })).rejects.toThrow('gh down');
  });

  test('a forge failure propagates as a plain error', async () => {
    writeConfig({ catchup: { lane: 'acct-a' } });
    const adapter = { viewerLogin: async () => 'me', claim: async () => { throw new Error('boom'); } } as unknown as ForgeAdapter;
    const err = await runClaim(args('--claim', '1'), { adapter, git: noGit }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(UsageError);
  });
});

describe('claim CLI exit codes', () => {
  const run = (...argv: string[]) => spawnSync('bun', ['run', path.join(import.meta.dirname, 'claim.ts'), ...argv], { encoding: 'utf8' });

  test('bad usage exits 2, a skipped claim exits 0 with one JSON line', () => {
    writeConfig({ repo: undefined });
    expect(run('--campaign-dir', dir).status).toBe(2);
    const ok = run('--campaign-dir', dir, '--claim', '3');
    expect(ok.status).toBe(0);
    expect(JSON.parse(ok.stdout)).toEqual({ verdict: 'SKIP', reason: 'no lane configured', probed: false });
  });

  test('a forge failure exits 1 with the message on stderr', () => {
    writeConfig({ repo: undefined, catchup: { lane: 'acct-a' } });
    const r = run('--campaign-dir', dir, '--claim', '3');
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('no "repo"');
  });
});
