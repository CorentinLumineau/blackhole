import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { probeIssue, runClaim, UsageError, type GitRunner } from './claim.ts';
import { textDigest } from './lib/author-trust.ts';
import { hasClaimMarker } from './lib/claim-marker.ts';
import { claimHolder } from './lib/claim-ref.ts';
import { claimRecord, memoryStore } from './lib/claim-ref-fake.ts';
import type { ForgeAdapter, ForgePr } from './lib/forge-adapter/types.ts';

let dir: string;
const writeConfig = (extra: Record<string, unknown> = {}): void => fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ repo: 'o/r', forge: 'github', ...extra }));
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claim-'));
  writeQueue({});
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
/** The issues these tests claim, as a sync left them; a claim of any other reads its author on the forge first. */
const QUEUED = Object.fromEntries([1, 3, 10, 11, 12, 13, 50, 55, 77, 88, 999].map((n) => [String(n), {}]));
const writeQueue = (issues: Record<string, unknown>): void => fs.writeFileSync(path.join(dir, 'queue.json'), JSON.stringify({ issues: { ...QUEUED, ...issues } }));
const noGit: GitRunner = () => null;
const refsGit = (...lines: string[]): GitRunner => (_cwd, a) => (a[0] === 'for-each-ref' ? lines.join('\n') : null);

describe('runClaim', () => {
  test('an issue whose Not before time is ahead is HELD, alone or in a group, with no ref or label, and free once it has passed', async () => {
    writeConfig({ catchup: { lane: 'acct-a' } });
    writeQueue({ '11': { status: 'ready' }, '12': { status: 'ready', not_before: '2027-01-01T09:00Z' } });
    const claim = async (asked: string, now: string) => {
      const f = fakeAdapter();
      const { store, refs } = memoryStore();
      const out = await runClaim(args('--claim', asked, '--now', String(Date.parse(now))), { adapter: f.adapter, git: noGit, store });
      return { out, labels: f.calls.length, refs: [...refs.keys()] };
    };
    for (const asked of ['12', '11,12']) {
      expect(await claim(asked, '2027-01-01T08:59:00Z')).toMatchObject({ out: { verdict: 'HELD', held_by: 'not-before:2027-01-01T09:00Z', issue: 12 }, labels: 0, refs: [] });
    }
    expect(await claim('12', '2027-01-01T09:00:00Z')).toMatchObject({ out: { verdict: 'CLAIMED', issue: 12 }, labels: 1, refs: [12] });
  });

  test('a Not before time does not stop the claim of an issue that already has a pull request', async () => {
    writeConfig({ catchup: { lane: 'acct-a' } });
    writeQueue({ '12': { status: 'in-flight', pr: 9, not_before: '2027-01-01T09:00Z' } });
    const f = fakeAdapter();
    expect(await runClaim(args('--claim', '12', '--now', String(Date.parse('2027-01-01T08:00:00Z'))), { adapter: f.adapter, git: noGit })).toMatchObject({ verdict: 'CLAIMED' });
  });

  test('an issue the owner has not accepted is HELD, alone or in a group, with or without a lane, and nothing is asked or written', async () => {
    writeQueue({ '11': { status: 'ready' }, '12': { status: 'blocked', awaiting_acceptance: true } });
    for (const config of [{}, { repo: undefined }, { catchup: { lane: 'acct-a' } }]) {
      writeConfig(config);
      for (const asked of ['12', '11,12']) {
        const f = fakeAdapter();
        expect(await runClaim(args('--claim', asked), { adapter: f.adapter, git: noGit })).toMatchObject({ verdict: 'HELD', held_by: 'awaiting-acceptance', issue: 12 });
        expect(f.calls).toEqual([]);
      }
    }
    const f = fakeAdapter();
    expect(await runClaim(args('--release', '12'), { adapter: f.adapter, git: noGit })).toMatchObject({ verdict: 'RELEASED' });
  });

  test.each([
    ['the owner', { authorAssociation: 'OWNER' }, 'CLAIMED'],
    ['a listed bot', { author: { login: 'helper[bot]' }, authorAssociation: 'NONE' }, 'CLAIMED'],
    ['an outside account', { authorAssociation: 'NONE' }, 'HELD'],
    ['an outside account, accepted by label', { authorAssociation: 'NONE', labels: [{ name: 'ready' }], lastEdit: '2026-11-17T11:00:00Z' }, 'CLAIMED'],
    ['an outside account, edited after the label', { authorAssociation: 'NONE', labels: [{ name: 'ready' }], lastEdit: '2026-11-17T13:00:00Z' }, 'HELD'],
    ['an outside account, whose text changed and was accepted after it was read', { authorAssociation: 'NONE', labels: [{ name: 'ready' }], lastEdit: '2026-11-17T11:00:00Z', acceptedBody: 'other' }, 'HELD'],
    ['a member, by a read of the access', { author: { login: 'dev' } }, 'CLAIMED'],
    ['an account whose access cannot be read', { author: { login: 'down' } }, 'HELD'],
    ['an unknown author', { author: undefined }, 'HELD'],
  ])('an issue with no queue entry, by %s, is judged on the forge', async (_name, row, verdict) => {
    writeConfig({ catchup: { lane: 'acct-a' }, trusted_authors: ['helper[bot]'] });
    const f = fakeAdapter();
    const { lastEdit, acceptedBody = '', ...shown } = row as { lastEdit?: string; acceptedBody?: string };
    const adapter = Object.assign(f.adapter, {
      issueView: async (number: number) => ({ number, title: 't', body: '', labels: [], milestone: null, state: 'OPEN' as const, author: { login: 'someone' }, ...shown }),
      issueComments: async () => [],
      textTimes: async () => ({ title: 't', body: acceptedBody, edited: lastEdit ?? null, labelled: '2026-11-17T12:00:00Z' }),
      associationReader: () => async ({ login }: { login: string }) => {
        if (login === 'down') throw new Error('HTTP 500');
        return login === 'dev' ? 'MEMBER' : 'NONE';
      },
    });
    const errors = spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(await runClaim(args('--claim', '70'), { adapter, git: noGit })).toMatchObject({ verdict, issue: 70, ...(verdict === 'HELD' ? { held_by: 'awaiting-acceptance' } : {}) });
    } finally {
      errors.mockRestore();
    }
    expect(f.calls).toHaveLength(verdict === 'HELD' ? 0 : 1);
    if (verdict === 'CLAIMED') expect(f.calls[0][4]).toMatchObject({ guard: { trusted: new Set(['helper[bot]']) } });
  });

  test('an accepted entry whose text was edited since is HELD, before anything is written', async () => {
    writeConfig({ catchup: { lane: 'acct-a' } });
    const row = { number: 70, title: 't', body: 'As CSV.', labels: [], milestone: null, state: 'OPEN' as const, author: { login: 'someone' }, authorAssociation: 'NONE' };
    writeQueue({ '70': { status: 'ready', accepted_text: textDigest(row) } });
    for (const [body, verdict] of [['As CSV.', 'CLAIMED'], ['As PDF.', 'HELD']]) {
      const f = fakeAdapter();
      const adapter = Object.assign(f.adapter, { issueView: async () => ({ ...row, body }), issueComments: async () => [] });
      expect(await runClaim(args('--claim', '70'), { adapter, git: noGit })).toMatchObject({ verdict, issue: 70 });
      expect(f.calls).toHaveLength(verdict === 'HELD' ? 0 : 1);
    }
  });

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

  test('no lane and a closed issue prints CLOSED, so nothing is dispatched', async () => {
    writeConfig();
    const f = fakeAdapter({ verdict: 'CLOSED' });
    expect(await runClaim(args('--claim', '12'), { adapter: f.adapter, git: noGit })).toEqual({ verdict: 'CLOSED', issue: 12, lane: null });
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

  describe('with claim refs', () => {
    const T0 = 1_766_000_000_000;
    const at = (ms = T0) => ['--now', String(ms)];
    const other = { lane: 'claude', holder: 'bbbbbbbbbbbb' };

    test('of two campaigns without a lane exactly one gets the issue, and the other learns who holds it', async () => {
      writeConfig();
      const { store, refs } = memoryStore();
      const run = () => runClaim(args('--claim', '12', ...at()), { adapter: fakeAdapter({ verdict: 'CLEAR' }).adapter, git: noGit, store });
      expect(await run()).toMatchObject({ verdict: 'SKIP', probed: true });
      expect(refs.get(12)?.record).toMatchObject({ state: 'held', lane: 'claude' });
      refs.set(12, { oid: 'x', record: claimRecord(other, T0) });
      expect(await run()).toEqual({ verdict: 'HELD', held_by: 'claude@bbbbbbbb', issue: 12, lane: null });
    });

    test('an issue held elsewhere is not labelled', async () => {
      writeConfig({ catchup: { lane: 'acct-a' } });
      const { store, refs } = memoryStore();
      refs.set(12, { oid: 'x', record: claimRecord(other, T0) });
      const f = fakeAdapter();
      expect(await runClaim(args('--claim', '12', ...at()), { adapter: f.adapter, git: noGit, store })).toMatchObject({ verdict: 'HELD' });
      expect(f.calls).toEqual([]);
    });

    test.each([['HELD'], ['CLOSED']])('a ref just won is freed when the forge answers %s', async (verdict) => {
      writeConfig({ catchup: { lane: 'acct-a' } });
      const { store, refs } = memoryStore();
      expect(await runClaim(args('--claim', '12', ...at()), { adapter: fakeAdapter({ verdict }).adapter, git: noGit, store })).toMatchObject({ verdict });
      expect(refs.get(12)?.record.state).toBe('free');
    });

    test('a ref just won is freed when the label write fails', async () => {
      writeConfig({ catchup: { lane: 'acct-a' } });
      const { store, refs } = memoryStore();
      const released: number[] = [];
      const adapter = { viewerLogin: async () => 'me', claim: async () => { throw new Error('gh down'); }, release: async (n: number) => (released.push(n), { verdict: 'RELEASED' }) } as unknown as ForgeAdapter;
      await expect(runClaim(args('--claim', '12', ...at()), { adapter, git: noGit, store })).rejects.toThrow('gh down');
      expect(released).toEqual([12]);
      expect(refs.get(12)?.record.state).toBe('free');
    });

    test('taking over a dead claim continues its branch and drops its label', async () => {
      writeConfig({ catchup: { lane: 'acct-a' } });
      const { store, refs } = memoryStore();
      refs.set(12, { oid: 'x', record: claimRecord({ ...other, lane: 'antigravity' }, T0 - 24 * 3_600_000) });
      const f = fakeAdapter({ verdict: 'RECLAIMED' });
      const git = refsGit('origin/antigravity/issue-12\t2026-11-17T11:00:00Z', 'origin/cursor/issue-12\t2026-11-17T11:00:00Z');
      await runClaim(args('--claim', '12', ...at()), { adapter: f.adapter, git, store });
      expect((f.calls[0][4] as { guard: unknown }).guard).toEqual({ hasOwnPr: false, branches: [{ ref: 'origin/cursor/issue-12', committedAt: '2026-11-17T11:00:00Z' }], ownBranch: null, lapsedLanes: ['antigravity'] });
    });

    test('a forge that takes no ref falls back to the labels and says so', async () => {
      writeConfig({ catchup: { lane: 'acct-a' } });
      const { store } = memoryStore({ refuses: true });
      const out = await runClaim(args('--claim', '12', ...at()), { adapter: fakeAdapter().adapter, git: noGit, store });
      expect(out).toMatchObject({ verdict: 'CLAIMED', warning: expect.stringContaining('namespace not allowed') });
    });

    test('--check says OWN, LOST, NONE and UNAVAILABLE, and --release frees the ref without a lane', async () => {
      writeConfig();
      const { store, refs } = memoryStore();
      const opts = { adapter: fakeAdapter({ verdict: 'CLEAR' }).adapter, git: noGit, store };
      const check = () => runClaim(args('--check', '12', ...at()), opts);
      expect(await check()).toEqual({ verdict: 'NONE', issue: 12 });
      await runClaim(args('--claim', '12', ...at()), opts);
      expect(await check()).toEqual({ verdict: 'OWN', issue: 12 });
      await runClaim(args('--release', '12', ...at()), opts);
      expect(refs.get(12)?.record.state).toBe('free');
      refs.set(12, { oid: 'x', record: claimRecord(other, T0) });
      expect(await check()).toEqual({ verdict: 'LOST', held_by: 'claude@bbbbbbbb', issue: 12 });
      expect(await runClaim(args('--check', '12'), { adapter: opts.adapter, git: noGit })).toEqual({ verdict: 'UNAVAILABLE', issue: 12 });
    });
  });

  describe('a group claimed as one', () => {
    const T0 = 1_766_000_000_000;
    const rival = { lane: 'claude', holder: 'bbbbbbbbbbbb' };
    const claimGroup = async (answers: Record<number, string>, setup: (refs: ReturnType<typeof memoryStore>['refs'], hooks: ReturnType<typeof memoryStore>['hooks']) => void = () => {}, lane: string | null = 'acct-a', stuck: number[] = []) => {
      writeConfig(lane ? { catchup: { lane } } : {});
      const { store, refs, hooks } = memoryStore();
      setup(refs, hooks);
      const calls: string[] = [];
      const adapter = {
        viewerLogin: async () => 'me',
        claim: async (n: number) => {
          calls.push(`claim ${n}`);
          if (answers[n] === 'DOWN') throw new Error('gh down');
          return { verdict: answers[n] ?? (lane ? 'CLAIMED' : 'CLEAR') };
        },
        release: async (n: number) => {
          calls.push(`release ${n}`);
          if (stuck.includes(n)) throw new Error('no answer');
          return { verdict: 'RELEASED' };
        },
      } as unknown as ForgeAdapter;
      const out = await runClaim(args('--claim', '12,11,13', '--now', String(T0)), { adapter, git: noGit, store }).catch((e: Error) => e);
      return { out, calls, held: [11, 12, 13].filter((n) => refs.get(n)?.record.state === 'held') };
    };

    test('wins every issue and labels each one', async () => {
      const { out, calls, held } = await claimGroup({});
      expect(out).toEqual({ verdict: 'CLAIMED', issue: 11, issues: [11, 12, 13], lane: 'acct-a', user: 'me' });
      expect(calls).toEqual(['claim 11', 'claim 12', 'claim 13']);
      expect(held).toEqual([11, 12, 13]);
    });

    test('enumerates refs/remotes/origin via git for-each-ref only once across all issues in a group (#3251)', async () => {
      writeConfig({ catchup: { lane: 'acct-a' } });
      const { store } = memoryStore();
      let forEachRefCalls = 0;
      const seenBranches: Array<unknown> = [];
      const adapter = {
        viewerLogin: async () => 'me',
        claim: async (_n: number, _lane: string, _user: string, opts?: { guard?: { branches?: unknown } }) => {
          seenBranches.push(opts?.guard?.branches);
          return { verdict: 'CLAIMED' };
        },
        release: async () => ({ verdict: 'RELEASED' }),
      } as unknown as ForgeAdapter;
      const git: GitRunner = (_cwd, a) => {
        if (a[0] === 'for-each-ref') {
          forEachRefCalls++;
          return 'origin/claude/issue-99\t2026-12-25T00:00:00Z\n';
        }
        return null;
      };
      const out = await runClaim(args('--claim', '11,12,13', '--now', String(T0)), { adapter, git, store });
      expect(out).toEqual({ verdict: 'CLAIMED', issue: 11, issues: [11, 12, 13], lane: 'acct-a', user: 'me' });
      expect(forEachRefCalls).toBe(1);
      expect(seenBranches).toEqual([
        [{ ref: 'origin/claude/issue-99', committedAt: '2026-12-25T00:00:00Z' }],
        [{ ref: 'origin/claude/issue-99', committedAt: '2026-12-25T00:00:00Z' }],
        [{ ref: 'origin/claude/issue-99', committedAt: '2026-12-25T00:00:00Z' }],
      ]);
    });

    test('a member whose ref a rival holds gives the others back, and nothing is labelled', async () => {
      const { out, calls, held } = await claimGroup({}, (refs) => refs.set(12, { oid: 'x', record: claimRecord(rival, T0) }));
      expect(out).toMatchObject({ verdict: 'HELD', issue: 12, held_by: 'claude@bbbbbbbb', issues: [11, 12, 13] });
      expect(calls).toEqual([]);
      expect(held).toEqual([12]);
    });

    test.each(['HELD', 'CLOSED'])('a member the forge answers %s for takes the labels and refs of the others back', async (verdict) => {
      const { out, calls, held } = await claimGroup({ 12: verdict });
      expect(out).toMatchObject({ verdict, issue: 12 });
      expect(calls).toEqual(['claim 11', 'claim 12', 'release 11']);
      expect(held).toEqual([]);
    });

    test('a label write that fails does the same, its own half-written label included, and reports the failure', async () => {
      const { out, calls, held } = await claimGroup({ 12: 'DOWN' });
      expect((out as Error).message).toBe('gh down');
      expect(calls).toEqual(['claim 11', 'claim 12', 'release 11', 'release 12']);
      expect(held).toEqual([]);
    });

    test('a label that cannot be taken back is named, and the others are still released', async () => {
      const { out, calls, held } = await claimGroup({ 13: 'DOWN' }, undefined, 'acct-a', [11]);
      expect((out as Error).message).toBe('gh down; the claim was not fully undone: #11 may keep its label (no answer)');
      expect(calls.slice(3)).toEqual(['release 11', 'release 12', 'release 13']);
      expect(held).toEqual([]);
    });

    test('a refusal keeps its answer when a label cannot be taken back, and says so', async () => {
      const { out, calls } = await claimGroup({ 12: 'HELD' }, undefined, 'acct-a', [11]);
      expect(out).toMatchObject({ verdict: 'HELD', issue: 12, warning: 'the claim was not fully undone: #11 may keep its label (no answer)' });
      expect(calls).toEqual(['claim 11', 'claim 12', 'release 11']);
    });

    test('refs that cannot be given back do not stop the labels, nor hide the answer', async () => {
      const down = () => { throw new Error('push failed'); };
      const warning = 'the claim was not fully undone: the claim refs may still be held (push failed)';
      const refused = await claimGroup({ 12: 'HELD' }, (_refs, hooks) => hooks.beforeWrite.push(() => {}, down));
      expect(refused.out).toMatchObject({ verdict: 'HELD', issue: 12, warning });
      expect(refused.calls).toEqual(['claim 11', 'claim 12', 'release 11']);
      const rivals = await claimGroup({}, (refs, hooks) => (refs.set(12, { oid: 'x', record: claimRecord(rival, T0) }), hooks.beforeWrite.push(() => {}, down)));
      expect(rivals.out).toMatchObject({ verdict: 'HELD', issue: 12, held_by: 'claude@bbbbbbbb', warning });
    });

    test('a claim this campaign had before the call survives a failed one', async () => {
      const ours = (refs: ReturnType<typeof memoryStore>['refs']) => refs.set(11, { oid: 'x', record: claimRecord(claimHolder(dir, 'acct-a'), T0) });
      for (const answer of ['ALREADY-OWN', 'CLAIMED']) {
        const { calls, held } = await claimGroup({ 11: answer, 12: 'HELD' }, ours);
        expect([answer, calls, held]).toEqual([answer, ['claim 11', 'claim 12'], [11]]);
      }
      expect((await claimGroup({ 11: 'DOWN' }, ours)).calls).toEqual(['claim 11']);
    });

    test.each<[string, object, string]>([
      ['no member has a pull request', { body: 'Closes #90' }, 'CAP-REACHED'],
      ['an open pull request closes a member that is not the lead', { body: 'Closes #12' }, 'CLAIMED'],
      ['the queue gives a member that open pull request', { body: '', number: 201 }, 'CLAIMED'],
      ['a member that is not the lead is P0', { body: '', p0: 13 }, 'CLAIMED'],
    ])('at the cap, when %s', async (_name, { body, number = 200, p0 }: { body?: string; number?: number; p0?: number }, verdict) => {
      writeConfig({ catchup: { lane: 'acct-a' }, wave_scheduling: { max_open_agent_prs: 1 } });
      writeQueue({ '12': { pr: 201 } });
      const adapter = {
        ...fakeAdapter().adapter,
        prList: async () => [{ number, title: 'x', body, headRefName: 'acct-a/issue-90', state: 'OPEN', mergedAt: null }],
        issueList: async () => (p0 ? [{ number: p0, title: 'x', body: '', labels: [{ name: 'priority:P0' }], milestone: null, state: 'OPEN' }] : []),
      } as unknown as ForgeAdapter;
      expect(await runClaim(args('--claim', '11,12,13'), { adapter, git: noGit })).toMatchObject({ verdict, issues: [11, 12, 13] });
    });

    test('without a lane it probes each issue', async () => {
      expect((await claimGroup({}, undefined, null)).out).toEqual({ verdict: 'SKIP', reason: 'no lane configured', issues: [11, 12, 13], probed: true });
      expect(await claimGroup({ 12: 'HELD' }, undefined, null)).toMatchObject({ out: { verdict: 'HELD', issue: 12 }, held: [] });
    });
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

  test('claim without --user falls back to empty user on GitHub App 403 and propagates other viewerLogin errors', async () => {
    writeConfig({ catchup: { lane: 'acct-a' } });
    const appToken = memoryStore();
    const ok = fakeAdapter();
    ok.adapter.viewerLogin = async () => {
      throw new Error('gh: Resource not accessible by integration (HTTP 403)');
    };
    const out = await runClaim(args('--claim', '12', '--now', '5'), { adapter: ok.adapter, git: noGit, store: appToken.store });
    expect(out).toEqual({ verdict: 'CLAIMED', issue: 12, lane: 'acct-a', user: '' });
    expect(ok.calls[0].slice(0, 4)).toEqual(['claim', 12, 'acct-a', '']);
    expect(appToken.refs.get(12)?.record.state).toBe('held');

    const failing = memoryStore();
    const bad = fakeAdapter();
    bad.adapter.viewerLogin = async () => {
      throw new Error('gh: Internal Server Error (HTTP 500)');
    };
    await expect(runClaim(args('--claim', '12', '--now', '5'), { adapter: bad.adapter, git: noGit, store: failing.store })).rejects.toThrow('HTTP 500');
    expect(bad.calls).toEqual([]);
    expect(failing.refs.get(12)?.record.state).toBe('free');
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
    [['--claim', '1,abc']],
    [['--release', '1,2']],
    [['--claim', '1', '--nope', 'x']],
    [['--claim', '1', '--lane', 'Bad Lane']],
  ])('bad usage %p is a UsageError', async (extra) => {
    writeConfig({ catchup: { lane: 'acct-a' } });
    await expect(runClaim(args(...extra), { adapter: fakeAdapter().adapter, git: noGit })).rejects.toBeInstanceOf(UsageError);
  });

  test.each([
    [['--claim', '1', '--campaign-dir', '']],
    [['--claim', '1', '--campaign-dir', '   ']],
    [['--claim', '1', '--campaign-dir']],
  ])('empty or valueless --campaign-dir %p rejects with UsageError before touching the forge', async (argv) => {
    const f = fakeAdapter();
    await expect(runClaim(argv, { adapter: f.adapter, git: noGit })).rejects.toThrow(UsageError);
    await expect(runClaim(argv, { adapter: f.adapter, git: noGit })).rejects.toThrow('--campaign-dir needs a value');
    expect(f.calls).toEqual([]);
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

  test('refuses new work at the default cap of 6 open agent PRs and names the cap', async () => {
    writeConfig({ catchup: { lane: 'antigravity' } });
    const openPrs = Array.from({ length: 6 }, (_, i) => ({
      number: 100 + i,
      title: `PR ${i}`,
      body: `Closes #${100 + i}`,
      headRefName: `antigravity/issue-${100 + i}`,
      state: 'OPEN' as const,
      mergedAt: null,
    }));
    const calls: string[] = [];
    const adapter = {
      prList: async () => openPrs,
      issueList: async () => [],
      claim: async () => (calls.push('claim'), { verdict: 'CLAIMED' }),
      viewerLogin: async () => 'me',
    } as unknown as ForgeAdapter;

    const result = await runClaim(args('--claim', '999'), { adapter, git: noGit });
    expect(result).toMatchObject({ verdict: 'CAP-REACHED', issue: 999, lane: 'antigravity', open_agent_prs: 6, cap: 6 });
    expect(String(result.reason)).toContain('6/6');
    expect(calls).toEqual([]);
  });

  test('human PRs do not count toward the cap, and wave_scheduling.max_open_agent_prs overrides the cap', async () => {
    writeConfig({ catchup: { lane: 'antigravity' }, wave_scheduling: { max_open_agent_prs: 2 } });
    const openPrs = [
      { number: 1, title: 'A', body: '', headRefName: 'antigravity/issue-1', state: 'OPEN' as const, mergedAt: null },
      { number: 2, title: 'Human', body: '', headRefName: 'feat/human-work', state: 'OPEN' as const, mergedAt: null },
      { number: 3, title: 'Human 2', body: '', headRefName: 'fix/human-fix', state: 'OPEN' as const, mergedAt: null },
    ];
    const adapter = {
      prList: async () => openPrs,
      issueList: async () => [],
      claim: async () => ({ verdict: 'CLAIMED' }),
      viewerLogin: async () => 'me',
    } as unknown as ForgeAdapter;

    expect(await runClaim(args('--claim', '50'), { adapter, git: noGit })).toMatchObject({ verdict: 'CLAIMED', issue: 50 });

    openPrs.push({ number: 4, title: 'B', body: '', headRefName: 'claude/issue-4', state: 'OPEN' as const, mergedAt: null });
    expect(await runClaim(args('--claim', '50'), { adapter, git: noGit })).toMatchObject({
      verdict: 'CAP-REACHED',
      open_agent_prs: 2,
      cap: 2,
    });
  });

  test('at cap, fixing an existing PR and priority:P0 issues remain allowed', async () => {
    writeConfig({ catchup: { lane: 'antigravity' }, wave_scheduling: { max_open_agent_prs: 1 } });
    writeQueue({ '10': { pr: 200 } });
    const openPrs: ForgePr[] = [
      { number: 200, title: 'Existing', body: 'Closes #10', headRefName: 'antigravity/issue-10', state: 'OPEN' as const, mergedAt: null },
    ];
    const adapter = {
      prList: async () => openPrs,
      issueList: async (filter?: { labels?: string[] }) =>
        filter?.labels?.includes('priority:P0')
          ? [{ number: 77, title: 'Urgent', body: '', labels: [{ name: 'priority:P0' }], milestone: null, state: 'OPEN' as const }]
          : [],
      claim: async () => ({ verdict: 'CLAIMED' }),
      release: async () => ({ verdict: 'RELEASED' }),
      viewerLogin: async () => 'me',
    } as unknown as ForgeAdapter;

    // Fixing an existing PR stays allowed
    expect(await runClaim(args('--claim', '10'), { adapter, git: noGit })).toMatchObject({ verdict: 'CLAIMED', issue: 10 });
    // priority:P0 is exempt
    expect(await runClaim(args('--claim', '77'), { adapter, git: noGit })).toMatchObject({ verdict: 'CLAIMED', issue: 77 });
    // A fork pull request that names the issue is not the campaign's own work, unless its author is trusted.
    const fork = { number: 300, title: 'Other', body: 'Closes #88', headRefName: 'patch-1', headRepoIsFork: true, author: { login: 'someone' }, authorAssociation: 'NONE', state: 'OPEN' as const, mergedAt: null };
    openPrs.push(fork);
    expect(await runClaim(args('--claim', '88'), { adapter, git: noGit })).toMatchObject({ verdict: 'CAP-REACHED', issue: 88 });
    openPrs[1] = { ...fork, authorAssociation: 'MEMBER' };
    expect(await runClaim(args('--claim', '88'), { adapter, git: noGit })).toMatchObject({ verdict: 'CLAIMED', issue: 88 });
    openPrs.pop();
    // Regular new work is refused
    expect(await runClaim(args('--claim', '88'), { adapter, git: noGit })).toMatchObject({ verdict: 'CAP-REACHED', issue: 88, cap: 1 });
    // Release stays allowed
    expect(await runClaim(args('--release', '10'), { adapter, git: noGit })).toMatchObject({ verdict: 'RELEASED', issue: 10 });
  });

  test('a draft an owner decision holds does not count toward the cap, until it is ready or a later answer releases it', async () => {
    writeConfig({ catchup: { lane: 'antigravity' }, wave_scheduling: { max_open_agent_prs: 1 } });
    writeQueue({ '10': { pr: 200 } });
    const hold = { date: '2026-12-17', text: 'When may it merge?', refs: [10], answer: 'hold until the suite is complete' };
    const claim = (decisions: object[], draft = true) => {
      fs.writeFileSync(path.join(dir, 'owner-decisions.json'), JSON.stringify({ decisions }));
      const adapter = {
        prList: async () => [{ number: 200, title: 'Held', body: 'Closes #10', headRefName: 'antigravity/issue-10', state: 'OPEN', mergedAt: null, draft }],
        issueList: async () => [],
        claim: async () => ({ verdict: 'CLAIMED' }),
        viewerLogin: async () => 'me',
      } as unknown as ForgeAdapter;
      return runClaim(args('--claim', '88'), { adapter, git: noGit });
    };
    expect(await claim([hold])).toMatchObject({ verdict: 'CLAIMED' });
    const release = { ...hold, answer: 'merge it' };
    const refused: Array<[object[], boolean?]> = [[[]], [[hold], false], [[hold, release]], [[hold, { ...release, date: 'yesterday' }]]];
    for (const [decisions, draft] of refused) {
      expect(await claim(decisions, draft)).toMatchObject({ verdict: 'CAP-REACHED', open_agent_prs: 1 });
    }
    // Holds that could not be read are the one refusal the operator has to repair a file for.
    const error = spyOn(console, 'error').mockImplementation(() => {});
    try {
      await claim([hold, { ...release, date: 'yesterday' }]);
      expect(error.mock.calls.flat().join('\n')).toMatch(/owner holds not read.*decision 2 has no valid "date"/);
      error.mockClear();
      await claim([hold]);
      expect(error).not.toHaveBeenCalled();
    } finally {
      error.mockRestore();
    }
  });

  test('stale closed queue PR and unfiltered issueList without priority:P0 label do not bypass the cap', async () => {
    writeConfig({ catchup: { lane: 'antigravity' }, wave_scheduling: { max_open_agent_prs: 1 } });
    // Issue 55 references closed PR #999 (not in openPrs)
    writeQueue({ '55': { pr: 999 } });
    const openPrs = [
      { number: 200, title: 'Other', body: 'Closes #10', headRefName: 'antigravity/issue-10', state: 'OPEN' as const, mergedAt: null },
    ];
    const adapter = {
      prList: async () => openPrs,
      // Simulate a backend returning unfiltered issues that do NOT carry priority:P0
      issueList: async () => [{ number: 55, title: 'Not P0', body: '', labels: [{ name: 'priority:P2' }], milestone: null, state: 'OPEN' as const }],
      claim: async () => ({ verdict: 'CLAIMED' }),
      viewerLogin: async () => 'me',
    } as unknown as ForgeAdapter;

    expect(await runClaim(args('--claim', '55'), { adapter, git: noGit })).toMatchObject({
      verdict: 'CAP-REACHED',
      issue: 55,
      open_agent_prs: 1,
      cap: 1,
    });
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

  test.each([
    [['--claim', '3', '--campaign-dir', '']],
    [['--claim', '3', '--campaign-dir', '   ']],
    [['--claim', '3', '--campaign-dir']],
  ])('empty or valueless --campaign-dir %p exits 2', (argv) => {
    const r = run(...argv);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('--campaign-dir needs a value');
    expect(r.stderr).toContain('usage: claim.ts');
    expect(r.stdout).toBe('');
  });
});

describe('probeIssue', () => {
  test('passes a probe-only guard to the adapter and returns HELD as is', async () => {
    const f = fakeAdapter({ verdict: 'HELD', held_by: 'branch:origin/acct-b/issue-9' });
    const r = await probeIssue(f.adapter, 9, { hasOwnPr: false, branches: [], ownBranch: null }, { leaseHours: 24, now: 5 });
    expect(r).toEqual({ verdict: 'HELD', held_by: 'branch:origin/acct-b/issue-9' });
    expect(f.calls).toEqual([['claim', 9, '', '', { leaseHours: 24, now: 5, guard: { probeOnly: true, hasOwnPr: false, branches: [], ownBranch: null } }]]);
  });

  test('a clear probe returns CLEAR: no peer holds the issue', async () => {
    const f = fakeAdapter({ verdict: 'CLEAR' });
    expect(await probeIssue(f.adapter, 9, { hasOwnPr: false, branches: [], ownBranch: null }, { leaseHours: 24 })).toEqual({ verdict: 'CLEAR' });
  });

  test.each([['open-pr'], ['branch:origin/acct-b/issue-12'], ['acct-b']])('claim --claim with no lane returns HELD for hold %s (dispatch refused)', async (heldBy) => {
    writeConfig();
    const f = fakeAdapter({ verdict: 'HELD', held_by: heldBy });
    expect(await runClaim(args('--claim', '12'), { adapter: f.adapter, git: noGit })).toEqual({ verdict: 'HELD', held_by: heldBy, issue: 12, lane: null });
  });
});

describe('per-session claim markers', () => {
  const T0 = 1_766_000_000_000;
  const at = (ms = T0) => ['--now', String(ms)];
  const marker = (session: string, ageS = 60, o: { lane?: string; id?: number; association?: string | null; login?: string } = {}) => ({
    id: o.id ?? 1,
    body: `<!-- claim: lane=${o.lane ?? 'acct-a'} session=${session} actor=a host=pc -->\nClaimed.`,
    createdAt: new Date(T0 - ageS * 1000).toISOString(),
    authorAssociation: o.association === undefined ? 'OWNER' : o.association,
    ...(o.login ? { authorLogin: o.login } : {}),
  });
  const withComments = (comments: Record<number, ReturnType<typeof marker>[]>, verdict: Record<string, unknown> = { verdict: 'CLAIMED' }) => {
    const f = fakeAdapter(verdict);
    f.adapter.issueComments = async (n: number, wants = () => true) => (comments[n] ?? []).filter((c) => wants(c.body));
    return f;
  };
  const run = (
    f: { adapter: ForgeAdapter },
    argv: string[],
    opts: { env?: Record<string, string | undefined>; store?: ReturnType<typeof memoryStore>['store'] } = {},
  ) =>
    runClaim(args(...argv, ...at()), {
      adapter: f.adapter,
      git: noGit,
      env: opts.env ?? { CLAUDE_CODE_SESSION_ID: 'me-1' },
      ...(opts.store ? { store: opts.store } : {}),
    });

  test('--claim returns HELD when another session holds a live marker and touches neither label nor claim ref', async () => {
    writeConfig({ catchup: { lane: 'acct-a' } });
    const { store, refs } = memoryStore();
    const f = withComments({ 12: [marker('other')] });
    expect(await run(f, ['--claim', '12'], { store })).toEqual({ verdict: 'HELD', held_by: 'acct-a@other', issue: 12, lane: 'acct-a' });
    expect(f.calls).toEqual([]);
    expect([...refs.keys()]).toEqual([]);
  });

  test('--claim with no lane returns HELD when another session holds a live marker for the default lane', async () => {
    writeConfig();
    const { store, refs } = memoryStore();
    const f = withComments({ 12: [marker('other', 60, { lane: 'claude' })] }, { verdict: 'CLEAR' });
    expect(await run(f, ['--claim', '12'], { store })).toEqual({ verdict: 'HELD', held_by: 'claude@other', issue: 12, lane: null });
    expect(f.calls).toEqual([]);
    expect([...refs.keys()]).toEqual([]);
  });

  test('--claim on a group refuses the whole group when any member carries another session\'s live marker, leaving labels and claim refs untouched', async () => {
    writeConfig({ catchup: { lane: 'acct-a' } });
    const { store, refs } = memoryStore();
    refs.set(11, { oid: 'x', record: claimRecord(claimHolder(dir, 'acct-a'), T0) });
    const f = withComments({ 12: [marker('other')] });
    expect(await run(f, ['--claim', '12,11,13'], { store })).toEqual({
      verdict: 'HELD',
      held_by: 'acct-a@other',
      issue: 12,
      issues: [11, 12, 13],
      lane: 'acct-a',
    });
    expect(f.calls).toEqual([]);
    expect([...refs.keys()]).toEqual([11]);
    expect(refs.get(11)?.record.state).toBe('held');
  });

  test.each([
    ['its own live marker', [marker('me-1')]],
    ['its own older marker beside a younger rival', [marker('me-1', 120), marker('other', 60, { id: 2 })]],
    ['an expired marker', [marker('other', 3 * 3600 + 1801)]],
    ['another lane\'s marker', [marker('other', 60, { lane: 'cursor' })]],
    ['a marker from an outside account', [marker('other', 60, { association: 'NONE' })]],
    ['a comment without a marker', [{ ...marker('other'), body: 'claim: session=other' }]],
    ['no marker at all', []],
  ])('--claim claims normally when an issue carries %s', async (_name, comments) => {
    writeConfig({ catchup: { lane: 'acct-a' } });
    const f = withComments({ 12: comments });
    expect(await run(f, ['--claim', '12'])).toMatchObject({ verdict: 'CLAIMED', issue: 12, lane: 'acct-a' });
    expect(f.calls).toHaveLength(1);
  });

  test('the oldest live marker wins, and a same-second tie goes to the lower comment id', async () => {
    writeConfig({ catchup: { lane: 'acct-a' } });
    const sameTime = marker('x').createdAt;
    const fOlder = withComments({ 12: [marker('other', 120), marker('me-1', 60, { id: 2 })] });
    expect(await run(fOlder, ['--claim', '12'])).toMatchObject({ verdict: 'HELD', held_by: 'acct-a@other', issue: 12 });
    const fTie = withComments({
      12: [
        { ...marker('me-1', 0, { id: 9 }), createdAt: sameTime },
        { ...marker('other', 0, { id: 3 }), createdAt: sameTime },
      ],
    });
    expect(await run(fTie, ['--claim', '12'])).toMatchObject({ verdict: 'HELD', held_by: 'acct-a@other', issue: 12 });
  });

  test.each([
    ['--session flag over env', ['--session', 'mcp:flag'], { CLAUDE_CODE_SESSION_ID: 'x' }, 'mcp:flag'],
    ['T3CODE_THREAD_ID before CLAUDE_CODE_SESSION_ID', [], { T3CODE_THREAD_ID: 'mcp:t3', CLAUDE_CODE_SESSION_ID: 'x' }, 'mcp:t3'],
  ])('the session comes from %s', async (_name, extra, env, session) => {
    writeConfig({ catchup: { lane: 'acct-a' } });
    const f = withComments({ 12: [marker(session)] });
    expect(await run(f, ['--claim', '12', ...extra], { env })).toMatchObject({ verdict: 'CLAIMED', issue: 12 });
  });

  test('without a session id every live marker is another session\'s on both --claim and --release', async () => {
    writeConfig({ catchup: { lane: 'acct-a' } });
    const fClaim = withComments({ 12: [marker('other')] });
    expect(await run(fClaim, ['--claim', '12'], { env: {} })).toMatchObject({ verdict: 'HELD', held_by: 'acct-a@other', issue: 12 });
    expect(fClaim.calls).toEqual([]);

    const fRelease = withComments({ 12: [marker('other')] });
    expect(await run(fRelease, ['--release', '12'], { env: {} })).toEqual({ verdict: 'HELD', held_by: 'acct-a@other', issue: 12, lane: 'acct-a' });
    expect(fRelease.calls).toEqual([]);
  });

  test('--release leaves label and claim ref intact when another session holds a live marker, and releases when this session holds it', async () => {
    writeConfig({ catchup: { lane: 'acct-a' } });
    const { store, refs } = memoryStore();
    const me = claimHolder(dir, 'acct-a');
    refs.set(12, { oid: 'x', record: claimRecord(me, T0) });

    const fOther = withComments({ 12: [marker('other')] });
    expect(await run(fOther, ['--release', '12'], { store })).toEqual({ verdict: 'HELD', held_by: 'acct-a@other', issue: 12, lane: 'acct-a' });
    expect(fOther.calls).toEqual([]);
    expect(refs.get(12)?.record.state).toBe('held');

    const fOwn = withComments({ 12: [marker('me-1')] });
    expect(await run(fOwn, ['--release', '12'], { store })).toEqual({ verdict: 'RELEASED', issue: 12, lane: 'acct-a' });
    expect(fOwn.calls).toEqual([['release', 12, 'acct-a']]);
    expect(refs.get(12)?.record.state).toBe('free');
  });

  test('--release without a lane leaves the claim ref intact when another session holds a live marker', async () => {
    writeConfig();
    const { store, refs } = memoryStore();
    const me = claimHolder(dir, 'claude');
    refs.set(12, { oid: 'x', record: claimRecord(me, T0) });

    const fOther = withComments({ 12: [marker('other', 60, { lane: 'claude' })] });
    expect(await run(fOther, ['--release', '12'], { store })).toEqual({ verdict: 'HELD', held_by: 'claude@other', issue: 12, lane: null });
    expect(refs.get(12)?.record.state).toBe('held');

    const fOwn = withComments({ 12: [marker('me-1', 60, { lane: 'claude' })] });
    expect(await run(fOwn, ['--release', '12'], { store })).toEqual({ verdict: 'SKIP', reason: 'no lane configured' });
    expect(refs.get(12)?.record.state).toBe('free');
  });

  test('only marker comments are looked up with unknownAccess=true, so marker-free threads and unreadable author access behave like initiative-claim', async () => {
    writeConfig({ catchup: { lane: 'acct-a' } });
    const fFree = fakeAdapter();
    fFree.adapter.issueComments = async (_n, wants = () => true, unknownAccess = false) => {
      expect(wants).toBe(hasClaimMarker);
      expect(unknownAccess).toBe(true);
      if (wants('LGTM, thanks')) throw new Error('needs admin access');
      return [];
    };
    expect(await run(fFree, ['--claim', '12'])).toMatchObject({ verdict: 'CLAIMED', issue: 12 });
    expect(await run(fFree, ['--release', '12'])).toMatchObject({ verdict: 'RELEASED', issue: 12 });

    const fUnknown = fakeAdapter();
    fUnknown.adapter.issueComments = async (_n, wants = () => true, unknownAccess = false) => {
      if (!unknownAccess) throw new Error('needs admin access');
      return [marker('other', 60, { association: null, login: 'outsider' })].filter((c) => wants(c.body));
    };
    expect(await run(fUnknown, ['--claim', '12'])).toMatchObject({ verdict: 'HELD', held_by: 'acct-a@other', issue: 12 });
    expect(await run(fUnknown, ['--release', '12'])).toMatchObject({ verdict: 'HELD', held_by: 'acct-a@other', issue: 12 });
  });

  const bot = () => marker('other', 60, { association: 'NONE', login: 'Host-App[bot]' });

  test('trusted_marker_authors honours listed bots case-insensitively on claim and release, and ignores unlisted bots', async () => {
    writeConfig({ catchup: { lane: 'acct-a' }, trusted_marker_authors: ['Host-App[BOT]'] });
    expect(await run(withComments({ 12: [bot()] }), ['--claim', '12'])).toMatchObject({ verdict: 'HELD', held_by: 'acct-a@other' });
    expect(await run(withComments({ 12: [bot()] }), ['--release', '12'])).toMatchObject({ verdict: 'HELD', held_by: 'acct-a@other' });

    writeConfig({ catchup: { lane: 'acct-a' }, trusted_marker_authors: ['another[bot]'] });
    expect(await run(withComments({ 12: [bot()] }), ['--claim', '12'])).toMatchObject({ verdict: 'CLAIMED', issue: 12 });
  });

  test.each([
    ['--claim', 'the default lease', 'CLAIMED', undefined],
    ['--claim', 'claim_marker_lease_hours 6', 'HELD', 6],
    ['--release', 'the default lease', 'RELEASED', undefined],
    ['--release', 'claim_marker_lease_hours 6', 'HELD', 6],
  ])('%s with a 4 h old marker of another session under %s answers %s', async (verb, _lease, verdict, claim_marker_lease_hours) => {
    writeConfig({ catchup: { lane: 'acct-a' }, ...(claim_marker_lease_hours ? { claim_marker_lease_hours } : {}) });
    const { store } = memoryStore();
    const f = withComments({ 12: [marker('other', 4 * 3600)] });
    expect(await run(f, [verb, '12'], { store })).toMatchObject({ verdict, issue: 12 });
    if (verdict === 'HELD') expect(f.calls).toEqual([]);
  });

  test.each([['zero', 0], ['a string', '6'], ['null', null]])('a claim_marker_lease_hours that is %s throws before touching labels or claim refs', async (_name, claim_marker_lease_hours) => {
    writeConfig({ catchup: { lane: 'acct-a' }, claim_marker_lease_hours });
    const { store, refs } = memoryStore();
    const f = withComments({});
    await expect(run(f, ['--claim', '12'], { store })).rejects.toThrow('claim_marker_lease_hours');
    await expect(run(f, ['--release', '12'], { store })).rejects.toThrow('claim_marker_lease_hours');
    expect(f.calls).toEqual([]);
    expect([...refs.keys()]).toEqual([]);
  });

  test.each([['a bare string', 'host-app[bot]'], ['an empty login', ['']], ['a number', [7]]])(
    'a malformed trusted_marker_authors (%s) throws before touching labels or claim refs',
    async (_name, trusted_marker_authors) => {
      writeConfig({ catchup: { lane: 'acct-a' }, trusted_marker_authors });
      const { store, refs } = memoryStore();
      const me = claimHolder(dir, 'acct-a');
      refs.set(12, { oid: 'x', record: claimRecord(me, T0) });
      const f = withComments({});
      await expect(run(f, ['--claim', '12'], { store })).rejects.toThrow('trusted_marker_authors');
      await expect(run(f, ['--release', '12'], { store })).rejects.toThrow('trusted_marker_authors');
      expect(f.calls).toEqual([]);
      expect(refs.get(12)?.record.state).toBe('held');
    },
  );

  test('an issue awaiting owner acceptance stays awaiting-acceptance even when carrying another session\'s marker', async () => {
    writeConfig({ catchup: { lane: 'acct-a' } });
    writeQueue({ '12': { status: 'blocked', awaiting_acceptance: true } });
    const { store, refs } = memoryStore();
    const f = withComments({ 12: [marker('other')] });
    expect(await run(f, ['--claim', '12'], { store })).toEqual({
      verdict: 'HELD',
      held_by: 'awaiting-acceptance',
      issue: 12,
      lane: 'acct-a',
    });
    expect(f.calls).toEqual([]);
    expect([...refs.keys()]).toEqual([]);
  });

  test('unreadable comments reject and touch neither labels nor claim refs', async () => {
    writeConfig({ catchup: { lane: 'acct-a' } });
    const { store, refs } = memoryStore();
    const me = claimHolder(dir, 'acct-a');
    refs.set(12, { oid: 'x', record: claimRecord(me, T0) });
    const f = fakeAdapter();
    f.adapter.issueComments = async () => {
      throw new Error('comments failed');
    };
    await expect(run(f, ['--claim', '12'], { store })).rejects.toThrow('comments failed');
    await expect(run(f, ['--release', '12'], { store })).rejects.toThrow('comments failed');
    expect(f.calls).toEqual([]);
    expect(refs.get(12)?.record.state).toBe('held');
  });

  test.each([[['--claim', '12', '--session']], [['--claim', '12', '--session', '']], [['--claim', '12', '--session', 'two words']]])(
    'bad --session %j is a UsageError',
    async (argv) => {
      writeConfig({ catchup: { lane: 'acct-a' } });
      await expect(run(fakeAdapter(), argv)).rejects.toBeInstanceOf(UsageError);
    },
  );
});
