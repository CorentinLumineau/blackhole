import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { lsRemoteHeads, runInitiativeClaim } from './initiative-claim.ts';
import { cleanGitEnv, runGit } from './lib/test-fixtures.ts';
import { textDigest } from './lib/author-trust.ts';
import { hasClaimMarker } from './lib/claim-marker.ts';
import { UsageError } from './lib/claim-cli.ts';
import { claimRecord, memoryStore } from './lib/claim-ref-fake.ts';
import { claimHolder } from './lib/claim-ref.ts';
import { claimIssue, releaseIssue, type ClaimOps, type ClaimSnapshot } from './lib/forge-adapter/claim.ts';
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
    expect(f.calls.map((c) => [c[0], c[1], c[2]])).toEqual([['claim', 1, 'claude'], ['claim', 2, 'claude']]);
    const q = JSON.parse(fs.readFileSync(queuePath(), 'utf8'));
    expect(q.issues['1']).toMatchObject({ initiative: 'x', milestone_id: 'M1' });
    expect(q.initiatives.x.milestones[0]).toMatchObject({ status: 'in-flight', dropped: [{ issue: 2, reason: 'closed' }] });
  });

  test('the hold labels of the config reach the claim, which lists the held issue', async () => {
    write({ issues: { 1: { status: 'ready', labels: ['wait'] }, 2: { status: 'ready' } } }, {}, { decisions: { owner_gate: { hold_labels: ['wait'] } } });
    const f = fakeAdapter();
    expect(await runInitiativeClaim(args(), { adapter: f.adapter, remoteBranches: noHeads })).toMatchObject({ claimed: [2], held: [1] });
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0][4]).toMatchObject({ guard: { holdLabels: ['wait'] } });
  });

  test('an answered owner decision holds its issue, and the hold note is not written to the queue', async () => {
    write();
    fs.writeFileSync(path.join(dir, 'owner-decisions.json'), JSON.stringify({ decisions: [{ id: 'PD-1', date: '2026-12-22', text: 'hold #2', answer: 'hold until the suite is complete', refs: [2] }] }));
    const f = fakeAdapter();
    expect(await runInitiativeClaim(args(), { adapter: f.adapter, remoteBranches: noHeads })).toMatchObject({ claimed: [1], held: [2] });
    expect(f.calls).toHaveLength(1);
    expect(JSON.parse(fs.readFileSync(queuePath(), 'utf8')).issues['2']).toEqual({ status: 'ready' });
  });

  test.each([
    'another lane: in-progress:other',
    'another session: peer-1',
    'open PR: other/issue-2',
  ])('an answered Hold holds its issue beside a %s note, even when the forge no longer holds it', async (notes) => {
    write({ issues: { 1: { status: 'ready' }, 2: { status: 'blocked', notes } } });
    fs.writeFileSync(path.join(dir, 'owner-decisions.json'), JSON.stringify({ decisions: [{ id: 'PD-1', date: '2026-12-22', text: 'hold #2', answer: 'Hold until Monday', refs: [2] }] }));
    const f = fakeAdapter();
    expect(await runInitiativeClaim(args(), { adapter: f.adapter, remoteBranches: noHeads })).toMatchObject({ claimed: [1], held: [2] });
    expect(f.calls).toHaveLength(1);
    expect(JSON.parse(fs.readFileSync(queuePath(), 'utf8')).issues['2']).toEqual({ status: 'blocked', notes });
  });

  test('without decisions.owner_gate, the default needs-owner label holds a blocked entry and leaves an unblocked entry alone', async () => {
    write(
      { issues: { 1: { status: 'blocked', labels: ['needs-owner'] }, 2: { status: 'ready', labels: ['needs-owner'] } } },
      { issues: [1, 2] },
    );
    const f = fakeAdapter();
    expect(await runInitiativeClaim(args(), { adapter: f.adapter, remoteBranches: noHeads })).toMatchObject({ claimed: [2], held: [1] });
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0][1]).toBe(2);
  });

  test('with decisions.owner_gate.pending_label configured, that label holds a blocked entry and needs-owner alone does not', async () => {
    write(
      { issues: { 1: { status: 'blocked', labels: ['ask-owner'] }, 2: { status: 'blocked', labels: ['needs-owner'] } } },
      { issues: [1, 2] },
      { decisions: { owner_gate: { pending_label: 'ask-owner' } } },
    );
    const f = fakeAdapter();
    expect(await runInitiativeClaim(args(), { adapter: f.adapter, remoteBranches: noHeads })).toMatchObject({ claimed: [2], held: [1] });
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0][1]).toBe(2);
  });

  test('an accepted issue whose text was edited since is not claimed, and the listed authors reach the claim', async () => {
    const row = { number: 1, title: 't', body: 'As CSV.', labels: [], milestone: null, state: 'OPEN' as const, author: { login: 'someone' }, authorAssociation: 'NONE' };
    write({ issues: { 1: { status: 'ready', accepted_text: textDigest(row) }, 2: { status: 'ready' } } }, {}, { trusted_authors: ['helper[bot]'] });
    const f = fakeAdapter();
    Object.assign(f.adapter, { issueView: async () => ({ ...row, body: 'As PDF.' }), issueComments: async () => [] });
    expect(await runInitiativeClaim(args(), { adapter: f.adapter, remoteBranches: noHeads })).toMatchObject({ claimed: [2], unaccepted: [1] });
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0][4]).toMatchObject({ guard: { trusted: new Set(['helper[bot]']) } });
  });

  test('a linked milestone that somebody took in the plan file meanwhile is not claimed', async () => {
    const campaign = path.join(dir, '.blackhole');
    const plan_file = 'documentation/milestones/x/plan.json';
    const put = (rel: string, value: unknown) => {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), JSON.stringify(value));
    };
    put('.blackhole/config.json', { repo: 'o/r', forge: 'github' });
    put('.blackhole/queue.json', { issues: { 1: { status: 'ready' } }, initiatives: { x: { topic: 't', status: 'active', plan_file, milestones: [{ id: 'M1', issues: [1], status: 'pending' }] } } });
    const f = fakeAdapter();
    const claim = () => runInitiativeClaim(['--campaign-dir', campaign, '--initiative', 'x', '--milestone', 'M1'], { adapter: f.adapter, remoteBranches: noHeads });
    await expect(claim()).rejects.toThrow(/x\/plan\.json is gone/);
    put(plan_file, { schema_version: 1, milestones: [{ id: 'M1', taken_by: 'crab' }] });
    await expect(claim()).rejects.toThrow(/M1 is taken by crab/);
    for (const state of ['done', 'dropped']) {
      put(plan_file, { schema_version: 1, milestones: [{ id: 'M1', state, taken_by: 'blackhole' }] });
      await expect(claim()).rejects.toThrow(`M1 is ${state} in`);
    }
    expect(f.calls).toEqual([]);
    put(plan_file, { schema_version: 1, milestones: [{ id: 'M1' }] });
    expect(await claim()).toMatchObject({ claimed: [1] });
  });

  test('hands over the brief of an initiative that has one', async () => {
    write({ initiatives: { x: { topic: 't', status: 'active', brief: { not_goals: ['Touch the release scripts'] }, milestones: [{ id: 'M1', issues: [1, 2], status: 'pending' }] } } });
    const out = await runInitiativeClaim(args(), { adapter: fakeAdapter().adapter, remoteBranches: noHeads });
    expect(String(out.brief)).toMatch(/^## Goals & Not-Goals\n[^]*- Touch the release scripts$/);
    expect(JSON.parse(fs.readFileSync(queuePath(), 'utf8')).initiatives.x.brief).toEqual({ not_goals: ['Touch the release scripts'] });
  });

  test('--brief prints the brief of a claimed initiative and touches neither the queue nor the forge', async () => {
    const x = { topic: 't', status: 'active', brief: { goals: ['g'] }, milestones: [{ id: 'M1', issues: [1, 2], status: 'in-flight' }] };
    write({ initiatives: { x, y: { ...x, brief: undefined } } });
    const before = fs.readFileSync(queuePath(), 'utf8');
    const f = fakeAdapter();
    const brief = (...extra: string[]) => runInitiativeClaim(['--campaign-dir', dir, '--brief', ...extra], { adapter: f.adapter });
    expect(await brief('--initiative', 'x')).toEqual({ initiative: 'x', brief: '## Goals & Not-Goals\nGoals:\n- g' });
    expect(await brief('--initiative', 'y')).toEqual({ initiative: 'y', brief: null });
    expect(f.calls).toEqual([]);
    expect(fs.readFileSync(queuePath(), 'utf8')).toBe(before);
    for (const bad of [[], ['--initiative', 'z'], ['--initiative', 'x', '--milestone', 'M1'], ['--initiative', 'x', '--release']]) await expect(brief(...bad)).rejects.toBeInstanceOf(UsageError);
  });

  test('reads catchup.lane from config and claims under it (treating host agent:<lane> as own), while --lane overrides it', async () => {
    const adapterWith = (snaps: Record<number, Partial<ClaimSnapshot>>) => {
      const store: Record<number, { state: 'OPEN' | 'CLOSED'; labels: string[]; assignees: string[] }> = {};
      const stateOf = (issue: number) => (store[issue] ??= { state: 'OPEN', labels: [], assignees: [], ...snaps[issue], labels: [...(snaps[issue]?.labels ?? [])], assignees: [...(snaps[issue]?.assignees ?? [])] });
      const opsFor = (issue: number): ClaimOps => {
        const s = stateOf(issue);
        return {
          read: async () => ({ state: s.state, labels: [...s.labels], assignees: [...s.assignees] }),
          prActivity: async () => null,
          ensureLabel: async () => {},
          labelAdd: async (_i, l) => void (!s.labels.includes(l) && s.labels.push(l)),
          labelRemove: async (_i, l) => void (s.labels = s.labels.filter((x) => x !== l)),
          assign: async (_i, u) => void (!s.assignees.includes(u) && s.assignees.push(u)),
          unassign: async (_i, u) => void (s.assignees = s.assignees.filter((x) => x !== u)),
        };
      };
      const adapter = {
        claim: async (issue: number, lane: string, user: string, lease?: ClaimLease) => claimIssue(opsFor(issue), issue, lane, user, lease),
        release: async (issue: number, lane: string) => releaseIssue(opsFor(issue), issue, lane, 'me'),
        viewerLogin: async () => 'me',
      } as unknown as ForgeAdapter;
      return { adapter, labelsOf: (issue: number) => [...stateOf(issue).labels] };
    };

    write({}, {}, { catchup: { lane: 'claude' } });
    const cfgForge = adapterWith({ 1: { labels: ['agent:claude'] }, 2: { labels: ['agent:cursor'] } });
    const fromConfig = await runInitiativeClaim(args(), { adapter: cfgForge.adapter, remoteBranches: noHeads });
    expect(fromConfig).toMatchObject({ claimed: [1], dropped: [{ issue: 2, reason: 'claimed-elsewhere' }] });
    expect(cfgForge.labelsOf(1)).toEqual(['agent:claude', 'in-progress:claude']);

    write({}, {}, { catchup: { lane: 'claude' } });
    const flagForge = adapterWith({ 1: { labels: ['agent:claude'] }, 2: { labels: ['agent:cursor'] } });
    const fromFlag = await runInitiativeClaim(args('--lane', 'cursor'), { adapter: flagForge.adapter, remoteBranches: noHeads });
    expect(fromFlag).toMatchObject({ claimed: [2], dropped: [{ issue: 1, reason: 'claimed-elsewhere' }] });
    expect(flagForge.labelsOf(2)).toEqual(['agent:cursor', 'in-progress:cursor']);
  });

  test('a one-issue milestone whose issue is claimed-elsewhere stays pending in queue.json', async () => {
    write({ issues: { 1: { status: 'ready' } } }, { issues: [1] });
    const f = fakeAdapter({ 1: 'HELD' });
    const out = await runInitiativeClaim(args(), { adapter: f.adapter, remoteBranches: noHeads });
    expect(out).toMatchObject({ claimed: [], dropped: [{ issue: 1, reason: 'claimed-elsewhere' }] });
    const q = JSON.parse(fs.readFileSync(queuePath(), 'utf8'));
    expect(q.initiatives.x.milestones[0]).toMatchObject({ status: 'pending', dropped: [{ issue: 1, reason: 'claimed-elsewhere' }] });
  });

  test('claim without --user skips assignee on GitHub App 403 and propagates other viewerLogin errors', async () => {
    write();
    const { store, refs } = memoryStore();
    const labels: Record<number, string[]> = { 1: [], 2: [] };
    const assigned: Array<[number, string]> = [];
    const opsFor = (issue: number): ClaimOps => ({
      read: async () => ({ state: 'OPEN', labels: [...labels[issue]], assignees: [] }),
      prActivity: async () => null,
      ensureLabel: async () => {},
      labelAdd: async (_i, l) => void labels[issue].push(l),
      labelRemove: async (_i, l) => void (labels[issue] = labels[issue].filter((x) => x !== l)),
      assign: async (i, u) => void assigned.push([i, u]),
      unassign: async () => {},
    });
    const appAdapter = {
      claim: async (issue: number, lane: string, user: string, lease?: ClaimLease) => claimIssue(opsFor(issue), issue, lane, user, lease),
      release: async (issue: number, lane: string) => releaseIssue(opsFor(issue), issue, lane, ''),
      viewerLogin: async () => {
        throw new Error('gh: Resource not accessible by integration (HTTP 403)');
      },
    } as unknown as ForgeAdapter;
    const out = await runInitiativeClaim(args(), { adapter: appAdapter, remoteBranches: noHeads, store });
    expect(out).toMatchObject({ claimed: [1, 2], dropped: [] });
    expect(labels).toEqual({ 1: ['in-progress:claude'], 2: ['in-progress:claude'] });
    expect(assigned).toEqual([]);
    expect([1, 2].map((n) => refs.get(n)?.record.state)).toEqual(['held', 'held']);

    write();
    const before = fs.readFileSync(queuePath(), 'utf8');
    const failing = memoryStore();
    const bad = fakeAdapter();
    bad.adapter.viewerLogin = async () => {
      throw new Error('gh: Internal Server Error (HTTP 500)');
    };
    await expect(runInitiativeClaim(args(), { adapter: bad.adapter, remoteBranches: noHeads, store: failing.store })).rejects.toThrow('HTTP 500');
    expect(bad.calls).toEqual([]);
    expect([...failing.refs.keys()]).toEqual([]);
    expect(fs.readFileSync(queuePath(), 'utf8')).toBe(before);
  });

  test('--release gives the milestone back: labels off under the resolved host lane, claim fields cleared, milestone pending', async () => {
    const claimed = (over: object) => ({ issues: { 1: { status: 'ready', phase: 'implement', initiative: 'x', milestone_id: 'M1', ...over }, 2: { status: 'ready' } }, initiatives: { x: { topic: 't', status: 'active', milestones: [{ id: 'M1', issues: [1, 2], status: 'in-flight' }] } } });
    const queue = () => JSON.parse(fs.readFileSync(queuePath(), 'utf8'));
    write(claimed({}));
    const f = fakeAdapter();
    expect(await runInitiativeClaim(args('--release'), { adapter: f.adapter })).toEqual({ initiative: 'x', milestone: 'M1', released: [1] });
    expect(f.calls).toEqual([['release', 1, 'claude']]);
    expect(queue().issues[1]).toEqual({ status: 'ready', phase: 'implement' });
    expect(queue().initiatives.x.milestones[0].status).toBe('pending');

    write(claimed({}), {}, { catchup: { lane: 'antigravity' } });
    const fCfg = fakeAdapter();
    await runInitiativeClaim(args('--release'), { adapter: fCfg.adapter });
    expect(fCfg.calls).toEqual([['release', 1, 'antigravity']]);

    write(claimed({}), {}, { catchup: { lane: 'antigravity' } });
    const fFlag = fakeAdapter();
    await runInitiativeClaim(args('--release', '--lane', 'cursor'), { adapter: fFlag.adapter });
    expect(fFlag.calls).toEqual([['release', 1, 'cursor']]);
  });

  test('--release keeps an issue with an open pull request, and the milestone with it', async () => {
    write({ issues: { 1: { status: 'in-flight', phase: 'review', pr: 9, initiative: 'x', milestone_id: 'M1' }, 2: { status: 'ready' } }, initiatives: { x: { topic: 't', status: 'active', milestones: [{ id: 'M1', issues: [1, 2], status: 'in-flight' }] } } });
    const f = fakeAdapter();
    expect(await runInitiativeClaim(args('--release'), { adapter: f.adapter })).toEqual({ initiative: 'x', milestone: 'M1', released: [], kept: [1] });
    expect(f.calls).toEqual([]);
    expect(JSON.parse(fs.readFileSync(queuePath(), 'utf8')).initiatives.x.milestones[0].status).toBe('in-flight');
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

  test('--release given a value throws UsageError without claiming or mutating queue.json (#4074)', async () => {
    write();
    const before = fs.readFileSync(queuePath(), 'utf8');
    for (const val of ['true', 'false', 'yes']) {
      const f = fakeAdapter();
      await expect(
        runInitiativeClaim(args('--release', val), { adapter: f.adapter, remoteBranches: noHeads }),
      ).rejects.toBeInstanceOf(UsageError);
      expect(f.calls).toEqual([]);
      expect(fs.readFileSync(queuePath(), 'utf8')).toBe(before);
    }
    const fBrief = fakeAdapter();
    await expect(
      runInitiativeClaim(['--campaign-dir', dir, '--brief', 'true', '--initiative', 'x'], { adapter: fBrief.adapter, remoteBranches: noHeads }),
    ).rejects.toBeInstanceOf(UsageError);
    expect(fBrief.calls).toEqual([]);
    expect(fs.readFileSync(queuePath(), 'utf8')).toBe(before);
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

  test('lsRemoteHeads and default runInitiativeClaim query target repo origin regardless of cwd or inherited GIT_REPO_ENV_VARS (#4092)', async () => {
    const initRepoWithOrigin = (name: string, branches: string[]) => {
      const bare = path.join(dir, `${name}-origin.git`);
      const work = path.join(dir, name);
      fs.mkdirSync(bare, { recursive: true });
      fs.mkdirSync(work, { recursive: true });
      runGit(bare, ['init', '--bare', '--quiet']);
      runGit(work, ['init', '--quiet', '-b', 'main']);
      fs.appendFileSync(path.join(work, '.git', 'config'), '[user]\n\temail = test@example.invalid\n\tname = test\n[commit]\n\tgpgsign = false\n');
      runGit(work, ['remote', 'add', 'origin', bare]);
      runGit(work, ['commit', '--allow-empty', '-m', 'init']);
      runGit(work, ['push', '-u', 'origin', 'main', '--quiet']);
      for (const b of branches) {
        runGit(work, ['branch', b]);
        runGit(work, ['push', 'origin', b, '--quiet']);
      }
      return work;
    };

    const targetRepo = initRepoWithOrigin('target', ['antigravity/issue-2']);
    const foreignRepo = initRepoWithOrigin('foreign', ['antigravity/issue-1']);
    const nonGitDir = path.join(dir, 'non-git');
    fs.mkdirSync(nonGitDir, { recursive: true });

    const poisonedEnv: NodeJS.ProcessEnv = {
      ...process.env,
      GIT_DIR: path.join(foreignRepo, '.git'),
      GIT_WORK_TREE: foreignRepo,
      GIT_INDEX_FILE: path.join(foreignRepo, '.git', 'index'),
    };

    // 1. Direct lsRemoteHeads ignores inherited GIT_REPO_ENV_VARS pointing at foreignRepo.
    const heads = await lsRemoteHeads(targetRepo, poisonedEnv);
    expect(heads.sort()).toEqual(['antigravity/issue-2', 'main']);

    // 2. Running from a non-git cwd (and from a different git repo with poisoned GIT_* env) reads targetRepo's origin.
    const probeScript = `import { lsRemoteHeads } from ${JSON.stringify(path.join(import.meta.dir, 'initiative-claim.ts'))}; console.log(JSON.stringify(await lsRemoteHeads(process.argv[1])));`;
    for (const [cwd, env] of [
      [nonGitDir, cleanGitEnv()],
      [foreignRepo, poisonedEnv],
    ] as const) {
      const r = spawnSync(process.execPath, ['-e', probeScript, targetRepo], { cwd, encoding: 'utf8', env });
      expect(r.status).toBe(0);
      expect((JSON.parse(r.stdout.trim()) as string[]).sort()).toEqual(['antigravity/issue-2', 'main']);
    }

    // 3. Default runInitiativeClaim (no remoteBranches override) targets path.dirname(campaignDir)'s origin,
    // dropping #2 (present on targetRepo's origin) and claiming #1 (present only on foreignRepo's origin).
    const campaignDir = path.join(targetRepo, '.blackhole');
    fs.mkdirSync(campaignDir, { recursive: true });
    fs.writeFileSync(path.join(campaignDir, 'config.json'), JSON.stringify({ repo: 'o/r', forge: 'github' }));
    fs.writeFileSync(
      path.join(campaignDir, 'queue.json'),
      JSON.stringify({
        issues: { 1: { status: 'ready' }, 2: { status: 'ready' } },
        initiatives: { x: { topic: 't', status: 'active', milestones: [{ id: 'M1', issues: [1, 2], status: 'pending' }] } },
      }),
    );
    const f = fakeAdapter();
    const out = await runInitiativeClaim(['--campaign-dir', campaignDir, '--initiative', 'x', '--milestone', 'M1'], { adapter: f.adapter });
    expect(out).toMatchObject({ claimed: [1], dropped: [{ issue: 2, reason: 'claimed-elsewhere' }] });
    expect(f.calls.map((c) => [c[0], c[1]])).toEqual([['claim', 1]]);
  }, 15_000);
});

describe('per-session claim markers', () => {
  const marker = (session: string, ageS = 60, o: { lane?: string; id?: number; association?: string | null; login?: string } = {}) => ({
    id: o.id ?? 1,
    body: `<!-- claim: lane=${o.lane ?? 'claude'} session=${session} actor=a host=pc -->\nClaimed.`,
    createdAt: new Date(Date.now() - ageS * 1000).toISOString(),
    authorAssociation: o.association === undefined ? 'OWNER' : o.association,
    ...(o.login ? { authorLogin: o.login } : {}),
  });
  const withComments = (comments: Record<number, ReturnType<typeof marker>[]>) => {
    const f = fakeAdapter();
    f.adapter.issueComments = async (n: number, wants = () => true) => (comments[n] ?? []).filter((c) => wants(c.body));
    return f;
  };
  const claimedQueue = () => write({ issues: { 1: { status: 'ready', initiative: 'x', milestone_id: 'M1' }, 2: { status: 'ready', initiative: 'x', milestone_id: 'M1' } } }, { status: 'in-flight' });
  const run = (f: { adapter: ForgeAdapter }, argv: string[], env: Record<string, string> = { CLAUDE_CODE_SESSION_ID: 'me-1' }) =>
    runInitiativeClaim(argv, { adapter: f.adapter, remoteBranches: noHeads, env });
  const claimedIssues = (calls: unknown[][]) => calls.filter((c) => c[0] === 'claim').map((c) => c[1]);
  const releasedIssues = (calls: unknown[][]) => calls.filter((c) => c[0] === 'release').map((c) => c[1]);

  test('a claim drops an issue another live session holds, without labelling it', async () => {
    write();
    const f = withComments({ 1: [marker('other')] });
    expect(await run(f, args())).toMatchObject({ claimed: [2], dropped: [{ issue: 1, reason: 'claimed-elsewhere' }] });
    expect(claimedIssues(f.calls)).toEqual([2]);
  });

  test.each([
    ['its own marker', [marker('me-1')]],
    ['its own older marker beside a younger one', [marker('me-1', 120), marker('other', 60, { id: 2 })]],
    ['an expired marker', [marker('other', 3 * 3600 + 1801)]],
    ['another lane\'s marker', [marker('other', 60, { lane: 'cursor' })]],
    ['a marker from an outside account', [marker('other', 60, { association: 'NONE' })]],
    ['a comment without a marker', [{ ...marker('other'), body: 'claim: session=other' }]],
  ])('a claim keeps an issue carrying %s', async (_name, comments) => {
    write();
    const f = withComments({ 1: comments });
    expect(await run(f, args())).toMatchObject({ claimed: [1, 2], dropped: [] });
  });

  test('a comment full of unfinished markers is read in linear time', () => {
    const started = performance.now();
    expect(hasClaimMarker('<!--claim:lane='.repeat(40_000))).toBe(false);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  test('the oldest live marker wins, and a same-second tie goes to the lower comment id', async () => {
    write();
    const at = marker('x').createdAt;
    const f = withComments({ 1: [marker('other', 120), marker('me-1', 60, { id: 2 })], 2: [{ ...marker('me-1', 0, { id: 9 }), createdAt: at }, { ...marker('other', 0, { id: 3 }), createdAt: at }] });
    expect(await run(f, args())).toMatchObject({ claimed: [] });
  });

  test.each([
    ['--session', ['--session', 'mcp:flag'], { CLAUDE_CODE_SESSION_ID: 'x' }, 'mcp:flag'],
    ['T3CODE_THREAD_ID before the Claude id', [], { T3CODE_THREAD_ID: 'mcp:t3', CLAUDE_CODE_SESSION_ID: 'x' }, 'mcp:t3'],
  ])('the session comes from %s', async (_name, extra, env, session) => {
    write();
    const f = withComments({ 1: [marker(session)] });
    expect(await run(f, args(...extra), env as Record<string, string>)).toMatchObject({ claimed: [1, 2] });
  });

  test('without a session id every live marker is another session\'s', async () => {
    write();
    expect(await run(withComments({ 1: [marker('other')] }), args(), {})).toMatchObject({ claimed: [2] });
    claimedQueue();
    const f = withComments({ 1: [marker('other')] });
    await run(f, args('--release'), {});
    expect(releasedIssues(f.calls)).toEqual([2]);
  });

  test('--release leaves the label of an issue another live session holds', async () => {
    claimedQueue();
    const f = withComments({ 1: [marker('other')], 2: [marker('me-1')] });
    expect(await run(f, args('--release'))).toEqual({ initiative: 'x', milestone: 'M1', released: [2], label_kept: [1] });
    expect(releasedIssues(f.calls)).toEqual([2]);
    expect(JSON.parse(fs.readFileSync(queuePath(), 'utf8')).issues['1'].initiative).toBeUndefined();
  });

  test('with no marker at all, claim and release are unchanged', async () => {
    write();
    const f = withComments({});
    const claim = await run(f, args());
    expect(claim).toMatchObject({ claimed: [1, 2], dropped: [] });
    expect(await run(f, args('--release'))).toEqual({ initiative: 'x', milestone: 'M1', released: [1, 2] });
    expect(releasedIssues(f.calls)).toEqual([1, 2]);
  });

  test('only the authors of marker comments are looked up, so a marker-free thread never fails a claim or a release', async () => {
    write();
    const f = fakeAdapter();
    f.adapter.issueComments = async (_n: number, wants = () => true) => {
      if (wants('LGTM, thanks')) throw new Error('needs admin access');
      return [];
    };
    expect(await run(f, args())).toMatchObject({ claimed: [1, 2] });
    expect(await run(f, args('--release'))).toMatchObject({ released: [1, 2] });
  });

  test('a claim and a release accept an author whose access is unreadable: only a live marker of this lane holds', async () => {
    const f = fakeAdapter();
    const thread: Record<number, ReturnType<typeof marker>[]> = {
      1: [marker('other', 60, { association: null, login: 'outsider' })],
      2: [marker('other', 48 * 3600, { association: null, login: 'outsider' }), marker('other', 60, { id: 2, lane: 'cursor', association: null, login: 'outsider' })],
    };
    f.adapter.issueComments = async (n: number, wants = () => true, unknownAccess = false) => {
      if (!unknownAccess) throw new Error('needs admin access');
      return (thread[n] ?? []).filter((c) => wants(c.body));
    };
    write();
    expect(await run(f, args())).toMatchObject({ claimed: [2], dropped: [{ issue: 1, reason: 'claimed-elsewhere' }] });
    claimedQueue();
    expect(await run(f, args('--release'))).toMatchObject({ released: [2], label_kept: [1] });
  });

  const bot = () => marker('other', 60, { association: 'NONE', login: 'Host-App[bot]' });
  const trusting = { trusted_marker_authors: ['host-app[bot]'] };

  test('a marker of an account listed in trusted_marker_authors holds, whatever its association', async () => {
    write({}, {}, trusting);
    expect(await run(withComments({ 1: [bot()] }), args())).toMatchObject({ claimed: [2], dropped: [{ issue: 1, reason: 'claimed-elsewhere' }] });
    write({ issues: { 1: { status: 'ready', initiative: 'x', milestone_id: 'M1' }, 2: { status: 'ready', initiative: 'x', milestone_id: 'M1' } } }, { status: 'in-flight' }, trusting);
    expect(await run(withComments({ 1: [bot()] }), args('--release'))).toMatchObject({ released: [2], label_kept: [1] });
  });

  test('a configured login matches whatever its case', async () => {
    write({}, {}, { trusted_marker_authors: ['Host-App[BOT]'] });
    expect(await run(withComments({ 1: [bot()] }), args())).toMatchObject({ claimed: [2] });
  });

  test('a marker whose author association the forge does not say counts', async () => {
    write();
    expect(await run(withComments({ 1: [marker('other', 60, { association: null })] }), args())).toMatchObject({ claimed: [2] });
  });

  test('a bot that trusted_marker_authors does not list is an outside account', async () => {
    write({}, {}, { trusted_marker_authors: ['another[bot]'] });
    expect(await run(withComments({ 1: [bot()] }), args())).toMatchObject({ claimed: [1, 2] });
  });

  test.each([['a bare string', 'host-app[bot]'], ['an empty login', ['']], ['a number', [7]]])('a malformed trusted_marker_authors (%s) labels nothing', async (_name, trusted_marker_authors) => {
    write({}, {}, { trusted_marker_authors });
    const f = withComments({});
    await expect(run(f, args())).rejects.toThrow('trusted_marker_authors');
    expect(f.calls).toEqual([]);
  });

  const fourHourMarker = () => ({ 1: [marker('other', 4 * 3600)] });

  test('a 4 h old marker does not hold a claim or a release under the default lease', async () => {
    write();
    expect(await run(withComments(fourHourMarker()), args())).toMatchObject({ claimed: [1, 2], dropped: [] });
    claimedQueue();
    expect(await run(withComments(fourHourMarker()), args('--release'))).toEqual({ initiative: 'x', milestone: 'M1', released: [1, 2] });
  });

  test('a longer claim_marker_lease_hours lets a 4 h old marker hold a claim and a release', async () => {
    write({}, {}, { claim_marker_lease_hours: 6 });
    expect(await run(withComments(fourHourMarker()), args())).toMatchObject({ claimed: [2], dropped: [{ issue: 1, reason: 'claimed-elsewhere' }] });
    write({ issues: { 1: { status: 'ready', initiative: 'x', milestone_id: 'M1' }, 2: { status: 'ready', initiative: 'x', milestone_id: 'M1' } } }, { status: 'in-flight' }, { claim_marker_lease_hours: 6 });
    expect(await run(withComments(fourHourMarker()), args('--release'))).toEqual({ initiative: 'x', milestone: 'M1', released: [2], label_kept: [1] });
  });

  test.each([['zero', 0], ['a negative number', -1], ['a string', '6'], ['null', null]])('a claim_marker_lease_hours that is %s labels nothing', async (_name, claim_marker_lease_hours) => {
    write({}, {}, { claim_marker_lease_hours });
    const f = withComments({});
    await expect(run(f, args())).rejects.toThrow('claim_marker_lease_hours');
    expect(f.calls).toEqual([]);
  });

  test('a claim_marker_lease_hours too large for a number is named as Infinity', async () => {
    write();
    fs.writeFileSync(path.join(dir, 'config.json'), '{"repo":"o/r","forge":"github","claim_marker_lease_hours":1e999}');
    await expect(run(withComments({}), args())).rejects.toThrow('claim_marker_lease_hours: expected a positive number, got Infinity');
  });

  test('a claim never takes the ref of an issue a marker holds', async () => {
    write();
    const { store, refs } = memoryStore();
    const written: number[] = [];
    const spy = { read: store.read, write: (...a: Parameters<typeof store.write>) => (written.push(...a[0].map((w) => w.issue)), store.write(...a)) };
    const f = withComments({ 1: [marker('other')] });
    await runInitiativeClaim(args(), { adapter: f.adapter, remoteBranches: noHeads, env: {}, store: spy });
    expect(written).toEqual([2]);
    expect([...refs.keys()]).toEqual([2]);
  });

  test('an issue that waits for the owner and carries another session\'s marker stays unaccepted, with no label or ref', async () => {
    write({ issues: { 1: { status: 'blocked', awaiting_acceptance: true }, 2: { status: 'ready' } } });
    const { store, refs } = memoryStore();
    const f = withComments({ 1: [marker('other')], 2: [marker('other')] });
    const out = await runInitiativeClaim(args(), { adapter: f.adapter, remoteBranches: noHeads, env: {}, store });
    expect(out).toMatchObject({ claimed: [], unaccepted: [1], dropped: [{ issue: 2, reason: 'claimed-elsewhere' }] });
    expect(f.calls).toEqual([]);
    expect([...refs.keys()]).toEqual([]);
  });

  test('--release leaves the ref of an issue a marker holds', async () => {
    claimedQueue();
    const { store, refs } = memoryStore();
    // A peer on the same campaign folder has this holder.
    const me = claimHolder(dir, 'claude');
    for (const n of [1, 2]) store.write([{ issue: n, parent: null, record: claimRecord(me, Date.now()) }], { atomic: true });
    await runInitiativeClaim(args('--release'), { adapter: withComments({ 1: [marker('other')] }).adapter, env: {}, store });
    expect([1, 2].map((n) => refs.get(n)?.record.state)).toEqual(['held', 'free']);
  });

  test('unreadable comments label and release nothing', async () => {
    write();
    const f = fakeAdapter();
    f.adapter.issueComments = async () => {
      throw new Error('comments failed');
    };
    await expect(run(f, args())).rejects.toThrow('comments failed');
    claimedQueue();
    await expect(run(f, args('--release'))).rejects.toThrow('comments failed');
    expect(f.calls).toEqual([]);
  });

  test.each([[['--session']], [['--session', 'two words']]])('usage error for %j', async (extra) => {
    write();
    await expect(run(fakeAdapter(), args(...extra))).rejects.toBeInstanceOf(UsageError);
  });
});

describe('agent_claim.py enforce --apply integration', () => {
  const memoryForge = (initial: Record<number, string[]> = {}) => {
    const store: Record<number, { state: 'OPEN' | 'CLOSED'; labels: string[]; assignees: string[] }> = {};
    const stateOf = (issue: number) => (store[issue] ??= { state: 'OPEN', labels: [...(initial[issue] ?? [])], assignees: [] });
    const opsFor = (issue: number): ClaimOps => {
      const s = stateOf(issue);
      return {
        read: async () => ({ state: s.state, labels: [...s.labels], assignees: [...s.assignees] }),
        prActivity: async () => null,
        ensureLabel: async () => {},
        labelAdd: async (_i, l) => void (!s.labels.includes(l) && s.labels.push(l)),
        labelRemove: async (_i, l) => void (s.labels = s.labels.filter((x) => x !== l)),
        assign: async (_i, u) => void (!s.assignees.includes(u) && s.assignees.push(u)),
        unassign: async (_i, u) => void (s.assignees = s.assignees.filter((x) => x !== u)),
      };
    };
    const adapter = {
      claim: async (issue: number, lane: string, user: string, lease?: ClaimLease) => claimIssue(opsFor(issue), issue, lane, user, lease),
      release: async (issue: number, lane: string) => releaseIssue(opsFor(issue), issue, lane, 'me'),
      viewerLogin: async () => 'me',
    } as unknown as ForgeAdapter;
    const labelsSnapshot = () => Object.fromEntries(Object.entries(store).map(([k, v]) => [k, [...v.labels]]));
    return { adapter, labelsSnapshot };
  };

  const enforcePr = (issues: Record<string, string[]>, pr: { number: number; ref: string; body: string }) => {
    const script = `
import json, sys
sys.path.insert(0, sys.argv[1])
import agent_claim as ac
payload = json.loads(sys.argv[2])
issues = {int(k): list(v) for k, v in payload["issues"].items()}
pr = payload["pr"]
class FakeGh(ac.Gh):
    def __init__(self):
        self.added = []
        super().__init__(lambda a, s=None: (_ for _ in ()).throw(AssertionError(f"unexpected gh {a}")))
    def labels_of_issue(self, repo, issue): return list(issues.get(issue, []))
    def label_exists(self, repo, name): return False
    def add_label(self, repo, number, name):
        self.added.append([number, name])
        issues.setdefault(number, []).append(name)
    def pr(self, repo, number): return {"number": number, "head": {"ref": pr["ref"]}, "body": pr["body"]}
gh = FakeGh()
code = ac.main(["enforce", "--repo", "o/r", "--pr", str(pr["number"]), "--apply"], gh=gh)
print(json.dumps({"code": code, "added": gh.added, "issues": issues}))
`;
    const r = spawnSync('python3', ['-B', '-c', script, import.meta.dir, JSON.stringify({ issues, pr })], { encoding: 'utf8' });
    expect(r.status).toBe(0);
    const lines = r.stdout.trim().split('\n');
    const result = JSON.parse(lines[lines.length - 1]) as { code: number; added: [number, string][]; issues: Record<string, string[]> };
    return { ...result, stderr: r.stderr };
  };

  test('default claude lane labels pass enforce --apply for a blackhole/ milestone PR and still reject a foreign cursor/ PR', async () => {
    write();
    const forge = memoryForge({ 1: ['ready'], 2: ['ready'] });
    const out = await runInitiativeClaim(args(), { adapter: forge.adapter, remoteBranches: noHeads });
    expect(out).toMatchObject({ claimed: [1, 2], dropped: [] });
    expect(forge.labelsSnapshot()).toEqual({ 1: ['ready', 'in-progress:claude'], 2: ['ready', 'in-progress:claude'] });

    const ownPr = enforcePr(forge.labelsSnapshot(), { number: 42, ref: 'blackhole/issue-1', body: 'Closes #1\nCloses #2' });
    expect(ownPr.code).toBe(0);
    expect(ownPr.added).toEqual([]);

    const foreignPr = enforcePr(forge.labelsSnapshot(), { number: 43, ref: 'cursor/issue-1', body: 'Closes #1' });
    expect(foreignPr.code).toBe(1);
    expect(foreignPr.added).toEqual([]);
    expect(foreignPr.stderr).toContain('in-progress:claude');
  });

  test('host lane antigravity labels pass enforce --apply for an antigravity/ milestone PR, reject cursor/, and clear on --release', async () => {
    write({}, {}, { catchup: { lane: 'antigravity' } });
    const forge = memoryForge({ 1: ['ready'], 2: ['ready'] });
    const out = await runInitiativeClaim(args(), { adapter: forge.adapter, remoteBranches: noHeads });
    expect(out).toMatchObject({ claimed: [1, 2], dropped: [] });
    expect(forge.labelsSnapshot()).toEqual({ 1: ['ready', 'in-progress:antigravity'], 2: ['ready', 'in-progress:antigravity'] });

    const ownPr = enforcePr(forge.labelsSnapshot(), { number: 52, ref: 'antigravity/issue-1', body: 'Closes #1\nCloses #2' });
    expect(ownPr.code).toBe(0);
    expect(ownPr.added).toEqual([]);

    const foreignPr = enforcePr(forge.labelsSnapshot(), { number: 53, ref: 'cursor/issue-1', body: 'Closes #1' });
    expect(foreignPr.code).toBe(1);
    expect(foreignPr.added).toEqual([]);
    expect(foreignPr.stderr).toContain('in-progress:antigravity');

    const released = await runInitiativeClaim(args('--release'), { adapter: forge.adapter });
    expect(released).toEqual({ initiative: 'x', milestone: 'M1', released: [1, 2] });
    expect(forge.labelsSnapshot()).toEqual({ 1: ['ready'], 2: ['ready'] });
  });
});
