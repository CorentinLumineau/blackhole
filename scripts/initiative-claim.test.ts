import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { runInitiativeClaim } from './initiative-claim.ts';
import { UsageError } from './lib/claim-cli.ts';
import { claimIssue, type ClaimOps, type ClaimSnapshot } from './lib/forge-adapter/claim.ts';
import type { ClaimLease, ForgeAdapter } from './lib/forge-adapter/types.ts';

let dir: string;
const queuePath = () => path.join(dir, 'queue.json');
const write = (extra: Record<string, unknown> = {}, milestone: Record<string, unknown> = {}, configExtra: Record<string, unknown> = {}) => {
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ repo: 'o/r', forge: 'github', ...configExtra }));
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

  test('reads catchup.lane from config and treats host agent:<lane> as own, while --lane overrides it', async () => {
    const adapterWith = (snaps: Record<number, Partial<ClaimSnapshot>>) =>
      ({
        claim: async (issue: number, lane: string, user: string, lease?: ClaimLease) => {
          const s = { state: 'OPEN' as const, labels: [] as string[], assignees: [] as string[], ...snaps[issue] };
          const ops: ClaimOps = {
            read: async () => ({ state: s.state, labels: [...s.labels], assignees: [...s.assignees] }),
            prActivity: async () => null,
            ensureLabel: async () => {},
            labelAdd: async (_i, l) => void s.labels.push(l),
            labelRemove: async () => {},
            assign: async (_i, u) => void s.assignees.push(u),
            unassign: async () => {},
          };
          return claimIssue(ops, issue, lane, user, lease);
        },
        release: async () => ({ verdict: 'NOT-HELD' }),
        viewerLogin: async () => 'me',
      }) as unknown as ForgeAdapter;

    write({}, {}, { catchup: { lane: 'claude' } });
    const fromConfig = await runInitiativeClaim(args(), { adapter: adapterWith({ 1: { labels: ['agent:claude'] }, 2: { labels: ['agent:cursor'] } }), remoteBranches: noHeads });
    expect(fromConfig).toMatchObject({ claimed: [1], dropped: [{ issue: 2, reason: 'claimed-elsewhere' }] });

    write({}, {}, { catchup: { lane: 'claude' } });
    const fromFlag = await runInitiativeClaim(args('--lane', 'cursor'), { adapter: adapterWith({ 1: { labels: ['agent:claude'] }, 2: { labels: ['agent:cursor'] } }), remoteBranches: noHeads });
    expect(fromFlag).toMatchObject({ claimed: [2], dropped: [{ issue: 1, reason: 'claimed-elsewhere' }] });
  });

  test('a one-issue milestone whose issue is claimed-elsewhere stays pending in queue.json', async () => {
    write({ issues: { 1: { status: 'ready' } } }, { issues: [1] });
    const f = fakeAdapter({ 1: 'HELD' });
    const out = await runInitiativeClaim(args(), { adapter: f.adapter, remoteBranches: noHeads });
    expect(out).toMatchObject({ claimed: [], dropped: [{ issue: 1, reason: 'claimed-elsewhere' }] });
    const q = JSON.parse(fs.readFileSync(queuePath(), 'utf8'));
    expect(q.initiatives.x.milestones[0]).toMatchObject({ status: 'pending', dropped: [{ issue: 1, reason: 'claimed-elsewhere' }] });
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
    [['--initiative', 'x', '--milestone', 'M1', '--lane']],
    [['--initiative', 'x', '--milestone', 'M1', '--lane', 'Bad Lane']],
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
