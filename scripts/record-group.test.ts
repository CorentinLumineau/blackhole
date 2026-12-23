import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { acquireClaims, checkClaim, claimGit, claimHolder, gitClaimStore, type ClaimStore } from './lib/claim-ref.ts';
import { makeTempDir } from './lib/fs.ts';
import { GH_CMD_STUB_UNRESOLVED, prependPath, writeBunCliStub } from './lib/test-fixtures.ts';
import { receiptId } from './lib/wave-plan.ts';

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

  const claimedGroup = (lane: string) => {
    git('init', '-q', '--bare', 'origin.git');
    git('init', '-q', '.');
    git('remote', 'add', 'origin', path.join(dir, 'origin.git'));
    const campaign = path.join(dir, '.blackhole');
    fs.mkdirSync(campaign);
    const member = { status: 'in-flight', phase: 'review', pr: 90, group_id: 'grp-11', group_lead: 11, group_members: [11, 12, 13] };
    fs.writeFileSync(path.join(campaign, 'queue.json'), JSON.stringify({ refreshed_at: 'x', issues: { '11': member, '12': member, '13': member } }));
    const store = gitClaimStore(dir) as ClaimStore;
    const me = claimHolder(campaign, lane);
    acquireClaims(store, [11, 12, 13], me, Date.now());
    return { campaign, store, me };
  };

  test.skipIf(GH_CMD_STUB_UNRESOLVED).each<[string, object, string[]]>([
    ['the configured lane', { catchup: { lane: 'acct-a' } }, []],
    ['the lane it is given', {}, ['--lane', 'acct-a']],
  ])('--split takes the label of %s off the member alone', async (_name, config, extra) => {
    const { campaign, store, me } = claimedGroup('acct-a');
    fs.writeFileSync(path.join(campaign, 'config.json'), JSON.stringify({ repo: 'o/r', forge: 'github', ...config }));
    const log = path.join(dir, 'gh.log');
    const bin = path.join(dir, 'bin');
    writeBunCliStub(
      bin,
      'gh',
      `const args = process.argv.slice(2).join(' ');
require('fs').appendFileSync(${JSON.stringify(log)}, args + '\\n');
const issue = { number: 12, title: 'x', body: '', state: 'open', labels: [{ name: 'in-progress:acct-a' }], assignees: [], updated_at: '2026-12-01T00:00:00Z' };
console.log(JSON.stringify(/(^| )user( |$)/.test(args) ? { login: 'me' } : args.includes('labels') ? [] : issue));`,
    );
    const r = await run(['--campaign-dir', campaign, '--split', '12', ...extra], { PATH: prependPath(bin) });
    expect(r.stderr).toBe('');
    expect(JSON.parse(r.stdout)).toMatchObject({ claim: 'RELEASED', written: true });
    const removed = fs.readFileSync(log, 'utf-8').split('\n').filter((line) => line.includes('DELETE'));
    expect(removed).toHaveLength(1);
    expect(decodeURIComponent(removed[0])).toContain('issues/12/labels/in-progress:acct-a');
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

  test('bad usage exits 2', async () => {
    expect((await run(['--campaign-dir', dir, '--split', 'x'])).code).toBe(2);
    expect((await run(['--campaign-dir', dir, '--split', '12', '--demote', '11'])).code).toBe(2);
    expect((await run(['--campaign-dir', dir, '--lane', 'a'])).code).toBe(2);
    expect((await run(['--campaign-dir', dir, '--demote', 'x'])).code).toBe(2);
    expect((await run(['--campaign-dir', dir, '--demote'])).code).toBe(2);
    expect((await run([])).code).toBe(2);
    expect((await run(['--campaign-dir', 'relative'])).code).toBe(2);
    expect((await run(['--campaign-dir', dir, '--nope', '1'])).code).toBe(2);
  });
});
