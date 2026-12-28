import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { acquireClaims, checkClaim, claimGit, claimHolder, gitClaimStore, type ClaimStore } from './lib/claim-ref.ts';
import type { ForgeAdapter } from './lib/forge-adapter/types.ts';
import { makeTempDir } from './lib/fs.ts';
import { GH_CMD_STUB_UNRESOLVED, prependPath, writeBunCliStub } from './lib/test-fixtures.ts';
import { receiptId } from './lib/wave-plan.ts';
import { main as runRecordGroupMain, parseCliArgs } from './record-group.ts';

// CLI contract for scripts/record-group.ts against a tmp campaign dir.
const root = path.resolve(import.meta.dirname);
const script = path.join(root, 'record-group.ts');

let dir: string;
const writeReceipt = (tamper = false) => {
  const body = { inputs_digest: 'digest', units: [{ id: 'acme#11', step: 'implement', members: [11, 12] }], actions: [], held: [] };
  const receipt = { ...body, receipt_id: tamper ? 'tampered' : receiptId(body), slots: { slots: 4, test_slots: 1, light_only: false }, at: '2026-12-04T00:00:00.000Z' };
  fs.writeFileSync(path.join(dir, 'wave-receipt.json'), JSON.stringify(receipt));
};
beforeEach(() => {
  dir = makeTempDir('record-group');
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ repo: 'acme' }));
  fs.writeFileSync(
    path.join(dir, 'queue.json'),
    JSON.stringify({ refreshed_at: 'x', issues: { '11': { status: 'ready', phase: 'handle' }, '12': { status: 'ready', phase: 'handle' } } }),
  );
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const git = (...args: string[]) => claimGit(dir, args);
const read = (name: string): string => fs.readFileSync(path.join(dir, name), 'utf-8');
const run = async (args: string[], env: Record<string, string> = {}) => {
  const proc = Bun.spawn(['bun', 'run', script, ...args], { cwd: root, env: { ...process.env, ...env }, stdout: 'pipe', stderr: 'pipe' });
  const [code, stdout, stderr] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  return { code, stdout, stderr };
};

describe('record-group CLI', () => {
  test('installs the group fields through the guard, snapshots the queue, and a rerun writes nothing', async () => {
    writeReceipt();
    const r = await run(['--campaign-dir', dir]);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({ grouped: [{ lead: 11, members: [11, 12] }], written: true });
    const issues = JSON.parse(read('queue.json')).issues;
    for (const n of ['11', '12']) expect(issues[n]).toMatchObject({ group_id: 'grp-11', group_lead: 11, group_members: [11, 12] });
    expect(fs.readdirSync(path.join(dir, 'archive')).some((f) => /^queue-.*\.json$/.test(f))).toBe(true);

    const before = read('queue.json');
    const again = await run(['--campaign-dir', dir]);
    expect(again.code).toBe(0);
    expect(JSON.parse(again.stdout).written).toBe(false);
    expect(read('queue.json')).toBe(before);
  });

  test('a group that lost a member is installed and named in the output', async () => {
    writeReceipt();
    const was = { status: 'ready', group_id: 'grp-11', group_lead: 11, group_members: [11, 12, 13] };
    fs.writeFileSync(path.join(dir, 'queue.json'), JSON.stringify({ refreshed_at: 'x', issues: { '11': was, '12': was, '13': { ...was, status: 'closed' } } }));
    const r = await run(['--campaign-dir', dir]);
    expect(JSON.parse(r.stdout)).toEqual({ grouped: [{ lead: 11, members: [11, 12] }], changed: [{ lead: 11, members: [11, 12], was: [11, 12, 13] }], written: true });
    expect(JSON.parse(read('queue.json')).issues['13']).toEqual({ status: 'closed' });
  });

  test('a tampered receipt is refused and queue.json is byte-identical', async () => {
    writeReceipt(true);
    const before = read('queue.json');
    const r = await run(['--campaign-dir', dir]);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('receipt_id');
    expect(read('queue.json')).toBe(before);
  });

  test('--demote clears the group through the guard, needs no receipt, and a rerun is already singleton', async () => {
    writeReceipt();
    expect((await run(['--campaign-dir', dir])).code).toBe(0);
    fs.rmSync(path.join(dir, 'wave-receipt.json'));
    const r = await run(['--campaign-dir', dir, '--demote', '11']);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({ demoted: { lead: 11, members: [11, 12] }, written: true });
    const issues = JSON.parse(read('queue.json')).issues;
    for (const n of ['11', '12']) expect(issues[n]).toEqual({ status: 'ready', phase: 'handle', group_demoted: true });

    const before = read('queue.json');
    const again = await run(['--campaign-dir', dir, '--demote', '11']);
    expect(again.code).toBe(0);
    expect(JSON.parse(again.stdout)).toEqual({ demoted: { lead: 11, members: [] }, written: false });
    expect(read('queue.json')).toBe(before);
  });

  test('--demote on a non-lead member is refused and queue.json is byte-identical', async () => {
    writeReceipt();
    expect((await run(['--campaign-dir', dir])).code).toBe(0);
    const before = read('queue.json');
    const r = await run(['--campaign-dir', dir, '--demote', '12']);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('#11');
    expect(read('queue.json')).toBe(before);
  });

  const claimedGroup = (lane: string, inMilestone = false) => {
    git('init', '-q', '--bare', 'origin.git');
    git('init', '-q', '.');
    git('remote', 'add', 'origin', path.join(dir, 'origin.git'));
    const campaign = path.join(dir, '.blackhole');
    fs.mkdirSync(campaign);
    const member = { status: 'in-flight', phase: 'review', pr: 90, group_id: 'grp-11', group_lead: 11, group_members: [11, 12, 13], ...(inMilestone ? { initiative: 'ini', milestone_id: 'M1' } : {}) };
    const initiatives = { ini: { topic: 't', status: 'active', milestones: [{ id: 'M1', issues: [11, 12, 13], status: 'in-flight' }] } };
    fs.writeFileSync(path.join(campaign, 'queue.json'), JSON.stringify({ refreshed_at: 'x', issues: { '11': member, '12': member, '13': member }, ...(inMilestone ? { initiatives } : {}) }));
    const store = gitClaimStore(dir) as ClaimStore;
    const me = claimHolder(campaign, lane);
    acquireClaims(store, [11, 12, 13], me, Date.now());
    return { campaign, store, me };
  };

  test.skipIf(GH_CMD_STUB_UNRESOLVED).each<[string, string, object, string[], string[]]>([
    ['the configured lane', 'acct-a', { catchup: { lane: 'acct-a' } }, [], ['in-progress:acct-a']],
    ['the lane it is given', 'acct-a', {}, ['--lane', 'acct-a'], ['in-progress:acct-a']],
    ['the default lane of a milestone', 'claude', {}, [], ['in-progress:claude']],
    ['the lane, and the claim labels of the config,', 'acct-a', { catchup: { lane: 'acct-a' }, claim_labels: ['agent:bot'] }, [], ['in-progress:acct-a', 'agent:bot']],
  ])('--split takes the label of %s off the member alone, and keeps what else changed meanwhile', async (_name, lane, config, extra, labels) => {
    const { campaign, store, me } = claimedGroup(lane, lane === 'claude');
    const queueFile = path.join(campaign, 'queue.json');
    fs.writeFileSync(path.join(campaign, 'config.json'), JSON.stringify({ repo: 'o/r', forge: 'github', ...config }));
    const log = path.join(dir, 'gh.log');
    const bin = path.join(dir, 'bin');
    writeBunCliStub(
      bin,
      'gh',
      `const args = process.argv.slice(2).join(' ');
require('fs').appendFileSync(${JSON.stringify(log)}, args + '\\n');
if (args.includes('DELETE')) {
  const file = ${JSON.stringify(queueFile)};
  const queue = JSON.parse(require('fs').readFileSync(file, 'utf-8'));
  queue.issues['11'].title = 'changed meanwhile';
  require('fs').writeFileSync(file, JSON.stringify(queue));
}
const issue = { number: 12, title: 'x', body: '', state: 'open', labels: [{ name: 'in-progress:${lane}' }], assignees: [], updated_at: '2026-12-01T00:00:00Z' };
console.log(JSON.stringify(/(^| )user( |$)/.test(args) ? { login: 'me' } : args.includes('labels') || args.includes('comments') ? [] : issue));`,
    );
    const r = await run(['--campaign-dir', campaign, '--split', '12', ...extra], { PATH: prependPath(bin) });
    expect(r.stderr).toBe('');
    expect(JSON.parse(r.stdout)).toMatchObject({ claim: 'RELEASED', written: true });
    const removed = fs.readFileSync(log, 'utf-8').split('\n').filter((line) => line.includes('DELETE'));
    expect(removed.map((line) => decodeURIComponent(line).match(/issues\/\S+/)?.[0])).toEqual(labels.map((label) => `issues/12/labels/${label}`));
    expect(JSON.parse(fs.readFileSync(queueFile, 'utf-8')).issues).toMatchObject({ '11': { title: 'changed meanwhile', group_members: [11, 13] }, '12': { status: 'ready' } });
    expect([11, 12, 13].map((n) => checkClaim(store, n, me, Date.now()).verdict)).toEqual(['OWN', 'NONE', 'OWN']);
  });

  test('--split takes one member out, frees its claim alone, and a rerun writes nothing', async () => {
    const { campaign, store, me } = claimedGroup('claude');
    const r = await run(['--campaign-dir', campaign, '--split', '12']);
    expect(r.stderr).toBe('');
    expect(JSON.parse(r.stdout)).toMatchObject({ split: { issue: 12, lead: 11, members: [11, 13] }, written: true });
    expect([11, 12, 13].map((n) => checkClaim(store, n, me, Date.now()).verdict)).toEqual(['OWN', 'NONE', 'OWN']);
    expect(JSON.parse(fs.readFileSync(path.join(campaign, 'queue.json'), 'utf-8')).issues['12']).toMatchObject({ status: 'ready', pr: null, group_demoted: true });
    expect(JSON.parse((await run(['--campaign-dir', campaign, '--split', '12'])).stdout).written).toBe(false);
  });

  test('importing scripts/record-group.ts does not execute the CLI', async () => {
    const mod = await import('./record-group.ts');
    expect(typeof mod.main).toBe('function');
    expect(typeof mod.parseCliArgs).toBe('function');
    const proc = Bun.spawn(['bun', '-e', `const m = await import(${JSON.stringify(script)}); console.log(typeof m.main);`], {
      cwd: root,
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [code, stdout, stderr] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    expect(code).toBe(0);
    expect(stderr).toBe('');
    expect(stdout.trim()).toBe('function');
  });

  test('--split outputs reloaded current.split when another member leaves during claim release', async () => {
    const member = { status: 'in-flight', phase: 'review', pr: 90, group_id: 'grp-11', group_lead: 11, group_members: [11, 12, 13] };
    const queueFile = path.join(dir, 'queue.json');
    fs.writeFileSync(queueFile, JSON.stringify({ refreshed_at: 'x', issues: { '11': member, '12': member, '13': member } }));
    const out: string[] = [];
    let claimArgs: string[] = [];

    await runRecordGroupMain(['--campaign-dir', dir, '--split', '12', '--lane', 'acct-a'], {
      runClaim: async (args) => {
        claimArgs = args;
        // Concurrent split removes #13 while the forge release is in flight.
        const remaining = { status: 'in-flight', phase: 'review', pr: 90, group_id: 'grp-11', group_lead: 11, group_members: [11, 12] };
        fs.writeFileSync(
          queueFile,
          JSON.stringify({
            refreshed_at: 'y',
            issues: { '11': remaining, '12': remaining, '13': { status: 'ready', phase: 'plan', pr: null, worktree: null, group_demoted: true } },
          }),
        );
        return { verdict: 'RELEASED', issue: 12, lane: 'acct-a' };
      },
      log: (line) => out.push(line),
      now: () => '2026-12-27T18:00:00.000Z',
    });

    expect(claimArgs).toEqual(['--release', '12', '--campaign-dir', dir, '--lane', 'acct-a']);
    expect(out).toHaveLength(1);
    expect(JSON.parse(out[0]!)).toEqual({
      split: { issue: 12, lead: 11, members: [11] },
      claim: 'RELEASED',
      written: true,
    });
    const persisted = JSON.parse(read('queue.json')).issues;
    expect(persisted['11']).toEqual({ status: 'in-flight', phase: 'review', pr: 90 });
    expect(persisted['12']).toMatchObject({ status: 'ready', phase: 'plan', pr: null, group_demoted: true });
    expect(persisted['13']).toMatchObject({ status: 'ready', phase: 'plan', pr: null, group_demoted: true });
  });

  test('--split outputs current.split with written: false when target is already split during claim release', async () => {
    const member = { status: 'in-flight', phase: 'review', pr: 90, group_id: 'grp-11', group_lead: 11, group_members: [11, 12, 13] };
    const queueFile = path.join(dir, 'queue.json');
    fs.writeFileSync(queueFile, JSON.stringify({ refreshed_at: 'x', issues: { '11': member, '12': member, '13': member } }));
    const out: string[] = [];
    let concurrentSnapshot = '';

    await runRecordGroupMain(['--campaign-dir', dir, '--split', '12'], {
      runClaim: async () => {
        // Another writer already split #12 while the forge release was running.
        const kept = { status: 'in-flight', phase: 'review', pr: 90, group_id: 'grp-11', group_lead: 11, group_members: [11, 13] };
        concurrentSnapshot = JSON.stringify({
          refreshed_at: 'y',
          issues: { '11': kept, '12': { status: 'ready', phase: 'plan', pr: null, worktree: null, group_demoted: true }, '13': kept },
        });
        fs.writeFileSync(queueFile, concurrentSnapshot);
        return { verdict: 'RELEASED', issue: 12 };
      },
      log: (line) => out.push(line),
      now: () => '2026-12-27T18:00:00.000Z',
    });

    expect(out).toHaveLength(1);
    expect(JSON.parse(out[0]!)).toEqual({
      split: { issue: 12, lead: null, members: [] },
      claim: 'RELEASED',
      written: false,
    });
    expect(read('queue.json')).toBe(concurrentSnapshot);
    expect(fs.existsSync(path.join(dir, 'archive'))).toBe(false);
  });

  test('--split reloads current.split after claim_labels labelRemove mutates queue.json', async () => {
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ repo: 'o/r', claim_labels: ['agent:bot'] }));
    const member = { status: 'in-flight', phase: 'review', pr: 90, group_id: 'grp-11', group_lead: 11, group_members: [11, 12, 13] };
    const queueFile = path.join(dir, 'queue.json');
    fs.writeFileSync(queueFile, JSON.stringify({ refreshed_at: 'x', issues: { '11': member, '12': member, '13': member } }));
    const out: string[] = [];
    const removedCalls: Array<{ target: { type: string; number: number }; labels: string[] }> = [];

    await runRecordGroupMain(['--campaign-dir', dir, '--split', '12'], {
      runClaim: async () => ({ verdict: 'RELEASED', issue: 12 }),
      claimAdapter: () =>
        ({
          labelRemove: async (target: { type: string; number: number }, labels: string[]) => {
            removedCalls.push({ target, labels });
            const remaining = { status: 'in-flight', phase: 'review', pr: 90, group_id: 'grp-11', group_lead: 11, group_members: [11, 12] };
            fs.writeFileSync(
              queueFile,
              JSON.stringify({
                refreshed_at: 'z',
                issues: { '11': remaining, '12': remaining, '13': { status: 'ready', phase: 'plan', pr: null, group_demoted: true } },
              }),
            );
          },
        }) as unknown as ForgeAdapter,
      log: (line) => out.push(line),
      now: () => '2026-12-27T18:00:00.000Z',
    });

    expect(removedCalls).toEqual([{ target: { type: 'issue', number: 12 }, labels: ['agent:bot'] }]);
    expect(JSON.parse(out[0]!)).toEqual({
      split: { issue: 12, lead: 11, members: [11] },
      claim: 'RELEASED',
      written: true,
    });
  });

  test('bad usage exits 2', async () => {
    expect((await run(['--campaign-dir', dir, '--split', 'x'])).code).toBe(2);
    expect((await run(['--campaign-dir', dir, '--split', '12', '--demote', '11'])).code).toBe(2);
    expect((await run(['--campaign-dir', dir, '--demote', '11', '--lane', 'a'])).code).toBe(2);
    expect((await run(['--campaign-dir', dir, '--lane', 'a'])).code).toBe(2);
    expect((await run(['--campaign-dir', dir, '--demote', 'x'])).code).toBe(2);
    expect((await run(['--campaign-dir', dir, '--demote'])).code).toBe(2);
    expect((await run(['--campaign-dir', dir, '--split', '99999999999999999999'])).code).toBe(2);
    expect((await run([])).code).toBe(2);
    expect((await run(['--campaign-dir', 'relative'])).code).toBe(2);
    expect((await run(['--campaign-dir', dir, '--nope', '1'])).code).toBe(2);
    expect((await run(['--campaign-dir', dir, 'extra'])).code).toBe(2);
    expect((await run(['--campaign-dir', dir, '--', '--split', '12'])).code).toBe(2);
    expect((await run(['--campaign-dir', '', '--campaign-dir', dir])).code).toBe(2);
    expect((await run(['--demote', '--campaign-dir', dir, '--demote', '11'])).code).toBe(2);
    expect(() =>
      parseCliArgs(['--campaign-dir', dir, 'extra'], (message) => {
        throw new Error(message);
      }),
    ).toThrow('unexpected argument: extra');
  });
});
