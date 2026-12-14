import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { runInitiativeClaim } from './initiative-claim.ts';
import { UsageError } from './lib/claim-cli.ts';
import type { ForgeAdapter } from './lib/forge-adapter/types.ts';

let dir: string;
const queuePath = () => path.join(dir, 'queue.json');
const write = (extra: Record<string, unknown> = {}, milestone: Record<string, unknown> = {}) => {
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ repo: 'o/r', forge: 'github' }));
  fs.writeFileSync(queuePath(), JSON.stringify({ issues: { 1: { status: 'ready' }, 2: { status: 'ready' } }, initiatives: { x: { topic: 't', status: 'active', milestones: [{ id: 'M1', issues: [1, 2], status: 'pending', ...milestone }] } }, ...extra }));
};
beforeEach(() => void (dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-cli-'))));
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const fakeAdapter = (verdicts: Record<number, string> = {}) => {
  const calls: unknown[][] = [];
  const adapter = {
    claim: async (...a: unknown[]) => (calls.push(['claim', ...a]), { verdict: verdicts[a[0] as number] ?? 'CLAIMED' }),
    release: async (...a: unknown[]) => (calls.push(['release', ...a]), { verdict: 'NOT-HELD' }),
    viewerLogin: async () => 'me',
  } as unknown as ForgeAdapter;
  return { adapter, calls };
};
const args = (...extra: string[]) => ['--campaign-dir', dir, '--initiative', 'x', '--milestone', 'M1', ...extra];
const noHeads = async () => [] as string[];

describe('runInitiativeClaim', () => {
  test('claims, writes the queue and lists the reusable artifacts', async () => {
    write();
    fs.mkdirSync(path.join(dir, 'plans'));
    fs.writeFileSync(path.join(dir, 'plans/issue-1.md'), '');
    const f = fakeAdapter({ 2: 'CLOSED' });
    const out = await runInitiativeClaim(args(), { adapter: f.adapter, remoteBranches: noHeads });
    expect(out).toEqual({ initiative: 'x', milestone: 'M1', claimed: [1], dropped: [{ issue: 2, reason: 'closed' }], unsynced: [], reuse: { 1: [path.join(dir, 'plans/issue-1.md')] } });
    const q = JSON.parse(fs.readFileSync(queuePath(), 'utf8'));
    expect(q.issues['1']).toMatchObject({ initiative: 'x', milestone_id: 'M1' });
    expect(q.initiatives.x.milestones[0]).toMatchObject({ status: 'in-flight', dropped: [{ issue: 2, reason: 'closed' }] });
  });

  test.each([
    [undefined, ['claude', 'blackhole']],
    ['other', ['other']],
  ])('passes the campaign lanes (config lane %j) to the claim as own lanes %j', async (lane, own) => {
    write();
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ repo: 'o/r', forge: 'github', ...(lane ? { catchup: { lane } } : {}) }));
    const f = fakeAdapter();
    await runInitiativeClaim(args(), { adapter: f.adapter, remoteBranches: noHeads });
    const leases = f.calls.map((c) => (c[4] as { guard: { ownLanes: string[] } }).guard.ownLanes);
    expect(f.calls.map((c) => c[2])).toEqual(['initiative', 'initiative']);
    expect(leases).toEqual([own, own]);
  });

  test('--release releases each entry of the milestone and leaves queue.json byte-identical', async () => {
    write({ issues: { 1: { status: 'in-flight', initiative: 'x', milestone_id: 'M1' }, 2: { status: 'ready' } } });
    const before = fs.readFileSync(queuePath(), 'utf8');
    const f = fakeAdapter();
    expect(await runInitiativeClaim(args('--release'), { adapter: f.adapter })).toEqual({ initiative: 'x', milestone: 'M1', released: [1] });
    expect(f.calls).toEqual([['release', 1, 'initiative']]);
    expect(fs.readFileSync(queuePath(), 'utf8')).toBe(before);
  });

  test.each([
    [['--initiative', 'x']],
    [['--initiative', 'x', '--milestone', 'M1', '--bogus', '1']],
    [['--initiative', 'x', '--milestone']],
    [['--initiative', 'nope', '--milestone', 'M1']],
    [['--initiative', 'x', '--milestone', 'M9']],
  ])('usage error for %j', async (argv) => {
    write();
    await expect(runInitiativeClaim(['--campaign-dir', dir, ...argv], { adapter: fakeAdapter().adapter })).rejects.toBeInstanceOf(UsageError);
  });

  test('an ineligible milestone and an ls-remote failure leave the queue untouched', async () => {
    write({}, { status: 'merged' });
    const before = fs.readFileSync(queuePath(), 'utf8');
    await expect(runInitiativeClaim(args(), { adapter: fakeAdapter().adapter, remoteBranches: noHeads })).rejects.toThrow('merged');
    write();
    const again = fs.readFileSync(queuePath(), 'utf8');
    const boom = async (): Promise<string[]> => {
      throw new Error('ls-remote failed');
    };
    const f = fakeAdapter();
    await expect(runInitiativeClaim(args(), { adapter: f.adapter, remoteBranches: boom })).rejects.toThrow('ls-remote failed');
    expect(f.calls).toEqual([]);
    expect(fs.readFileSync(queuePath(), 'utf8')).toBe(again);
    expect(before).not.toBe(again);
  });

  test('a refused queue write throws and leaves queue.json untouched', async () => {
    write({ issues: { 1: { status: 'ready' }, 2: { status: 'ready' }, 3: { status: 'bogus' } } });
    const before = fs.readFileSync(queuePath(), 'utf8');
    await expect(runInitiativeClaim(args(), { adapter: fakeAdapter().adapter, remoteBranches: noHeads })).rejects.toThrow('queue write refused');
    expect(fs.readFileSync(queuePath(), 'utf8')).toBe(before);
  });

  test('the process exits 2 on a usage error', () => {
    write();
    const r = spawnSync('bun', ['run', path.join(import.meta.dir, 'initiative-claim.ts'), '--campaign-dir', dir], { encoding: 'utf8' });
    expect(r.status).toBe(2);
  });
});
