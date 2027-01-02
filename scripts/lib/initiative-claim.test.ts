import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { Initiative, QueueIssue } from './campaign-status/types.ts';
import { claimIssue, type ClaimOps, type ClaimSnapshot } from './forge-adapter/claim.ts';
import { claimRecord, memoryStore } from './claim-ref-fake.ts';
import { acquireClaims, releaseClaims, type ClaimStore } from './claim-ref.ts';
import { applyClaim, claimMilestone, DEFAULT_INITIATIVE_LANE, resolveInitiativeLane, reusableArtifacts, type ClaimDeps } from './initiative-claim.ts';
import { validateStateWrite } from './state-write-guard.ts';

const entry = (over: Record<string, unknown> = {}): QueueIssue => ({ status: 'ready', ...over }) as QueueIssue;
const ini = (over: Record<string, unknown> = {}, milestone: Record<string, unknown> = {}): Record<string, Initiative> => ({
  x: { topic: 't', status: 'active', milestones: [{ id: 'M1', issues: [1, 2, 3], status: 'pending', ...milestone }], ...over } as Initiative,
});
const base = (issues: Record<string, QueueIssue> = { 1: entry(), 2: entry(), 3: entry() }, initiatives = ini()) => ({ issues, initiatives, initiative: 'x', milestone: 'M1', user: 'me' });

// In-memory forge behind the real `claimIssue`, so the label and open-PR rules run.
const memoryClaim = (snaps: Record<number, Partial<ClaimSnapshot> & { pr?: string | null }>): ClaimDeps['claim'] => (issue, lane, user, lease) => {
  const s = { state: 'OPEN' as const, labels: [] as string[], assignees: [] as string[], pr: null, ...snaps[issue] };
  const ops: ClaimOps = {
    read: async () => ({ state: s.state, labels: [...s.labels], assignees: [...s.assignees] }),
    prActivity: async () => s.pr,
    ensureLabel: async () => {},
    labelAdd: async (_i, l) => void s.labels.push(l),
    labelRemove: async () => {},
    assign: async (_i, u) => void s.assignees.push(u),
    unassign: async () => {},
  };
  return claimIssue(ops, issue, lane, user, lease);
};
const fake = (verdict: Record<number, string> = {}, heads: string[] = []) => {
  const calls: Array<[number, string, string]> = [];
  let probes = 0;
  const deps: ClaimDeps = {
    claim: async (i, l, u) => (calls.push([i, l, u]), { verdict: (verdict[i] ?? 'CLAIMED') as 'CLAIMED' }),
    remoteBranches: async () => (probes++, heads),
  };
  return { deps, calls, probes: () => probes };
};

describe('re-check', () => {
  test('a CLOSED verdict is dropped closed and never claimed', async () => {
    const f = fake({ 2: 'CLOSED' });
    expect(await claimMilestone(f.deps, base())).toEqual({ claimed: [1, 3], dropped: [{ issue: 2, reason: 'closed' }], unsynced: [] });
  });
  test('a done queue entry is dropped closed without a forge call', async () => {
    const f = fake();
    const out = await claimMilestone(f.deps, base({ 1: entry({ status: 'merged' }), 2: entry(), 3: entry() }));
    expect(out.dropped).toEqual([{ issue: 1, reason: 'closed' }]);
    expect(f.calls.map((c) => c[0])).toEqual([2, 3]);
  });
  test('an issue that waits for the owner to accept it is not claimed and stays in the milestone', async () => {
    const f = fake();
    const out = await claimMilestone(f.deps, base({ 1: entry({ status: 'blocked', awaiting_acceptance: true }), 2: entry(), 3: entry() }));
    expect(out).toEqual({ claimed: [2, 3], dropped: [], unsynced: [], unaccepted: [1] });
    expect(f.calls.map((c) => c[0])).toEqual([2, 3]);
    expect(await claimMilestone({ ...fake().deps, waits: async (n) => n === 3 }, base())).toMatchObject({ claimed: [1, 2], unaccepted: [3] });
  });
  test('a ready entry that waits for the owner takes no claim ref, is listed as held and stays in the milestone', async () => {
    const f = fake();
    const asked: number[][] = [];
    const refs: ClaimDeps['refs'] = { me: { holder: 'me', lane: 'claude', campaign_dir: 'd' }, acquire: (issues) => (asked.push(issues), { lost: [], won: issues, before: new Map() }), release: () => {} };
    const issues = { 1: entry({ labels: ['wait'] }), 2: entry(), 3: entry({ status: 'blocked', notes: 'awaiting-user' }) };
    const args = { ...base(issues), holdLabels: ['wait'] };
    const out = await claimMilestone({ ...f.deps, refs }, args);
    expect(out).toEqual({ claimed: [2], dropped: [], unsynced: [], held: [1, 3] });
    expect(asked).toEqual([[2]]);
    expect(f.calls.map((c) => c[0])).toEqual([2]);
    const applied = applyClaim(args, out, 't');
    expect(applied.issues['1']).toEqual(issues[1]);
    expect(applied.initiatives.x.milestones[0]).toEqual({ id: 'M1', issues: [1, 2, 3], status: 'in-flight' });
  });
  test('an issue whose Not before time is ahead is held and stays in the milestone; one whose time has passed, or that is worked, is claimed', async () => {
    const at = (ms: number): string => `${new Date(Date.now() + ms).toISOString().slice(0, 16)}Z`;
    const f = fake();
    const issues = { 1: entry({ not_before: at(7_200_000) }), 2: entry({ not_before: at(-7_200_000) }), 3: entry({ status: 'in-flight', not_before: at(7_200_000) }) };
    expect(await claimMilestone(f.deps, base(issues))).toEqual({ claimed: [2, 3], dropped: [], unsynced: [], held: [1] });
    expect(f.calls.map((c) => c[0])).toEqual([2, 3]);
  });
  test('a hold label only the forge shows labels nothing, and the claim ref won for it is released', async () => {
    const released: number[][] = [];
    const refs: ClaimDeps['refs'] = { me: { holder: 'me', lane: 'claude', campaign_dir: 'd' }, acquire: (issues) => ({ lost: [], won: issues, before: new Map() }), release: (issues) => void released.push(issues) };
    const snap = { labels: ['wait'], assignees: [] as string[] };
    const claim = memoryClaim({ 1: snap });
    const out = await claimMilestone({ claim, refs, remoteBranches: async () => [] }, { ...base(), holdLabels: ['wait'] });
    expect(out).toEqual({ claimed: [2, 3], dropped: [], unsynced: [], held: [1] });
    expect(released).toEqual([[1]]);
    expect(snap).toEqual({ labels: ['wait'], assignees: [] });
  });
  test('a blocked entry that waits for the owner outside the ready holds is held too', async () => {
    const f = fake();
    const out = await claimMilestone(f.deps, base({ 1: entry({ status: 'blocked', notes: 'awaiting-design-approval' }), 2: entry(), 3: entry() }));
    expect(out).toMatchObject({ claimed: [2, 3], held: [1] });
  });
  test('a blocked entry with the default or configured owner-gate label is held, while an unblocked entry with the default label is claimed', async () => {
    const f = fake();
    const issues = {
      1: entry({ status: 'blocked', labels: ['needs-owner'] }),
      2: entry({ status: 'ready', labels: ['needs-owner'] }),
      3: entry({ status: 'blocked', labels: ['other'] }),
    };
    expect(await claimMilestone(f.deps, base(issues))).toMatchObject({ claimed: [2, 3], held: [1] });
    const custom = fake();
    expect(await claimMilestone(custom.deps, { ...base({ 1: entry({ status: 'blocked', labels: ['gate:pending'] }), 2: entry({ status: 'blocked', labels: ['needs-owner'] }), 3: entry() }), holdLabels: ['gate:pending'], ownerGateLabel: 'gate:pending' })).toMatchObject({ claimed: [2, 3], held: [1] });
    const forgeOnly = memoryClaim({ 1: { labels: ['needs-owner'] }, 2: { labels: ['needs-owner'] } });
    expect(await claimMilestone({ claim: forgeOnly, remoteBranches: async () => [] }, base({ 1: entry({ status: 'blocked' }), 2: entry({ status: 'ready' }), 3: entry() }))).toMatchObject({ claimed: [2, 3], held: [1] });
  });
  test('an answered hold overlaid beside a foreign note still holds the entry', async () => {
    const f = fake();
    const raw = { 1: entry({ status: 'blocked', notes: 'another lane: in-progress:x' }), 2: entry({ status: 'ready', notes: 'open PR: other/branch' }), 3: entry() };
    const judged = {
      1: entry({ status: 'blocked', notes: 'another lane: in-progress:x; awaiting-user: PD-1 hold' }),
      2: entry({ status: 'ready', notes: 'open PR: other/branch; awaiting-user: PD-2 hold' }),
      3: entry(),
    };
    expect(await claimMilestone(f.deps, { ...base(raw), judged })).toMatchObject({ claimed: [3], held: [1, 2] });
  });
  test('a held issue keeps the claim taken before, whether the queue or only the forge shows the hold', async () => {
    const me = { lane: 'claude', holder: 'aaaaaaaaaaaa' };
    for (const labels of [['wait', 'in-progress:claude'], []]) {
      const { store, refs } = memoryStore();
      acquireClaims(store, [1], me, 1);
      const released: number[][] = [];
      const snap = { labels: ['wait', 'in-progress:claude'] };
      const out = await claimMilestone(
        { claim: memoryClaim({ 1: snap }), remoteBranches: async () => [], refs: { me, acquire: (n) => acquireClaims(store, n, me, 2), release: (n) => void released.push(n) } },
        { ...base({ 1: entry({ labels }), 2: entry(), 3: entry() }), holdLabels: ['wait'] },
      );
      expect(out).toMatchObject({ claimed: [2, 3], held: [1] });
      expect(released).toEqual([]);
      expect(refs.get(1)?.record.state).toBe('held');
      expect(snap.labels).toEqual(['wait', 'in-progress:claude']);
    }
  });
  test('a claim run on an in-flight milestone takes a freed member and takes nothing from the claimed ones', async () => {
    const tagged = { initiative: 'x', milestone_id: 'M1' };
    const issues = { 1: entry(), 2: entry(tagged), 3: entry({ ...tagged, pr: 7 }) };
    const own = { labels: ['in-progress:claude'], assignees: ['me'] };
    const args = base(issues, ini({}, { status: 'in-flight' }));
    const out = await claimMilestone({ claim: memoryClaim({ 2: own, 3: { ...own, pr: '2026-12-28T00:00:00Z' } }), remoteBranches: async () => [] }, args);
    expect(out).toEqual({ claimed: [1, 2], dropped: [{ issue: 3, reason: 'claimed-elsewhere' }], unsynced: [] });
    const applied = applyClaim(args, out, 't');
    expect(applied.issues['1']).toMatchObject(tagged);
    expect(applied.issues['3']).toEqual(issues[3]);
    expect(applied.initiatives.x.milestones[0]).toMatchObject({ status: 'in-flight', issues: [1, 2, 3] });
  });
  test('on a later run a claimed member with a pushed branch is claimed again only while its claim ref stands', async () => {
    const me = { lane: 'claude', holder: 'aaaaaaaaaaaa' };
    const { store } = memoryStore();
    acquireClaims(store, [2], me, 1);
    const args = base({ 1: entry(), 2: entry({ initiative: 'x', milestone_id: 'M1' }), 3: entry() }, ini({}, { status: 'in-flight' }));
    const deps = { claim: memoryClaim({ 2: { labels: ['in-progress:claude'], assignees: ['me'] } }), remoteBranches: async () => ['claude/issue-2-x'] };
    const withRef = await claimMilestone({ ...deps, refs: { me, acquire: (n) => acquireClaims(store, n, me, 2), release: () => {} } }, args);
    expect(withRef).toEqual({ claimed: [1, 2, 3], dropped: [], unsynced: [] });
    expect((await claimMilestone(deps, args)).dropped).toEqual([{ issue: 2, reason: 'claimed-elsewhere' }]);
  });
  test('a hold label does not take back an issue already worked, and holds nothing when none is configured', async () => {
    const worked = { 1: entry({ pr: 7, labels: ['wait'] }), 2: entry({ status: 'in-flight', labels: ['wait'] }), 3: entry() };
    const claim = memoryClaim({ 1: { labels: ['wait'] }, 2: { labels: ['wait'] } });
    expect((await claimMilestone({ claim, remoteBranches: async () => [] }, { ...base(worked), holdLabels: ['wait'] })).claimed).toEqual([1, 2, 3]);
    const f = fake();
    expect((await claimMilestone(f.deps, base({ 1: entry({ labels: ['wait', 'needs-owner'] }), 2: entry(), 3: entry() }))).claimed).toEqual([1, 2, 3]);
  });
  test('a foreign lane label and an open PR come back HELD from claimIssue and are dropped', async () => {
    const claim = memoryClaim({ 1: { labels: ['in-progress:other'] }, 2: { pr: '2026-01-01T00:00:00Z' } });
    const out = await claimMilestone({ claim, remoteBranches: async () => [] }, base());
    expect(out).toEqual({ claimed: [3], dropped: [{ issue: 1, reason: 'claimed-elsewhere' }, { issue: 2, reason: 'claimed-elsewhere' }], unsynced: [] });
  });
  test('host lane own agent:<host> and in-progress:<host> labels are claimed while another lane stays HELD', async () => {
    const claim = memoryClaim({ 1: { labels: ['agent:claude'] }, 2: { labels: ['in-progress:claude'] }, 3: { labels: ['agent:cursor'] } });
    const out = await claimMilestone({ claim, remoteBranches: async () => [] }, { ...base(), hostLane: 'claude' });
    expect(out).toEqual({ claimed: [1, 2], dropped: [{ issue: 3, reason: 'claimed-elsewhere' }], unsynced: [] });
  });
  test('without a configured host lane, legacy own lanes (claude, blackhole) are claimed while other lanes stay HELD', async () => {
    const claim = memoryClaim({ 1: { labels: ['agent:claude'] }, 2: { labels: ['in-progress:blackhole'] }, 3: { labels: ['agent:cursor'] } });
    const out = await claimMilestone({ claim, remoteBranches: async () => [] }, base());
    expect(out).toEqual({ claimed: [1, 2], dropped: [{ issue: 3, reason: 'claimed-elsewhere' }], unsynced: [] });
  });
  test('an entry naming another initiative or milestone is dropped moved', async () => {
    const f = fake();
    const out = await claimMilestone(f.deps, base({ 1: entry({ initiative: 'y', milestone_id: 'M1' }), 2: entry({ initiative: 'x', milestone_id: 'M9' }), 3: entry({ initiative: 'x', milestone_id: 'M1' }) }));
    expect(out).toEqual({ claimed: [3], dropped: [{ issue: 1, reason: 'moved' }, { issue: 2, reason: 'moved' }], unsynced: [] });
  });
});

describe('claim refs', () => {
  const T0 = Date.parse('2026-12-22T10:00:00Z');
  const A = { lane: 'claude', holder: 'aaaaaaaaaaaa' };
  const B = { lane: 'claude', holder: 'bbbbbbbbbbbb' };
  const withRefs = (store: ClaimStore, me = A) => ({ refs: { me, acquire: (n: number[]) => acquireClaims(store, n, me, T0), release: (n: number[]) => void releaseClaims(store, n, me, T0) } });

  test('of two campaigns claiming one milestone at once, one gets every issue and the other none', async () => {
    const { store, hooks } = memoryStore();
    hooks.beforeWrite.push(() => void acquireClaims(store, [1, 2, 3], B, T0));
    const mine = await claimMilestone({ ...fake().deps, ...withRefs(store) }, base());
    const rival = await claimMilestone({ ...fake().deps, ...withRefs(store, B) }, base());
    expect(mine.claimed).toEqual([]);
    expect(mine.dropped.map((d) => d.reason)).toEqual(['claimed-elsewhere', 'claimed-elsewhere', 'claimed-elsewhere']);
    expect(rival.claimed).toEqual([1, 2, 3]);
  });

  test('an issue the forge turns down gives its ref back; the others keep theirs', async () => {
    const { store, refs } = memoryStore();
    const out = await claimMilestone({ ...fake({ 2: 'HELD' }).deps, ...withRefs(store) }, base());
    expect(out.claimed).toEqual([1, 3]);
    expect([1, 2, 3].map((n) => refs.get(n)?.record.state)).toEqual(['held', 'free', 'held']);
  });

  test('the branch an earlier holder left is continued; without an earlier claim it holds the issue', async () => {
    const { store, refs } = memoryStore();
    refs.set(2, { oid: 'x', record: claimRecord(B, T0 - 24 * 3_600_000) });
    const out = await claimMilestone({ ...fake({}, ['blackhole/issue-2', 'blackhole/issue-3']).deps, ...withRefs(store) }, base());
    expect(out.claimed).toEqual([1, 2]);
    expect(out.dropped).toEqual([{ issue: 3, reason: 'claimed-elsewhere' }]);
  });

  test('a forge that takes no ref leaves the labels in charge and says so', async () => {
    const out = await claimMilestone({ ...fake().deps, ...withRefs(memoryStore({ refuses: true }).store) }, base());
    expect(out).toMatchObject({ claimed: [1, 2, 3], warning: expect.stringContaining('namespace not allowed') });
  });
});

describe('remote branch probe', () => {
  test('a head naming the issue drops it before any forge call', async () => {
    const f = fake({}, ['blackhole/issue-2']);
    const out = await claimMilestone(f.deps, base());
    expect(out.dropped).toEqual([{ issue: 2, reason: 'claimed-elsewhere' }]);
    expect(f.calls.map((c) => c[0])).toEqual([1, 3]);
  });
  test('issue-123 does not match #12', async () => {
    const f = fake({}, ['blackhole/issue-123']);
    const out = await claimMilestone(f.deps, base({ 12: entry() }, ini({}, { issues: [12] })));
    expect(out.claimed).toEqual([12]);
  });
  test("the initiative's own branches are ignored", async () => {
    const f = fake({}, ['initiative/x-m1']);
    expect((await claimMilestone(f.deps, base())).claimed).toEqual([1, 2, 3]);
  });
  test('a throwing probe propagates and labels nothing', async () => {
    const f = fake();
    f.deps.remoteBranches = async () => {
      throw new Error('ls-remote failed');
    };
    await expect(claimMilestone(f.deps, base())).rejects.toThrow('ls-remote failed');
    expect(f.calls).toEqual([]);
  });
});

describe('claim', () => {
  test('resolveInitiativeLane returns the host lane when set and defaults to claude', () => {
    expect(DEFAULT_INITIATIVE_LANE).toBe('claude');
    expect(resolveInitiativeLane()).toBe('claude');
    expect(resolveInitiativeLane(null)).toBe('claude');
    expect(resolveInitiativeLane('')).toBe('claude');
    expect(resolveInitiativeLane('claude')).toBe('claude');
    expect(resolveInitiativeLane('antigravity')).toBe('antigravity');
    expect(resolveInitiativeLane('cursor')).toBe('cursor');
  });
  test('free issues are claimed in the default claude lane when hostLane is unset, in listed order, one at a time', async () => {
    const f = fake();
    const out = await claimMilestone(f.deps, base());
    expect(out.claimed).toEqual([1, 2, 3]);
    expect(f.calls).toEqual([[1, 'claude', 'me'], [2, 'claude', 'me'], [3, 'claude', 'me']]);
  });
  test('free issues are claimed in the explicit host lane when hostLane is set', async () => {
    const f = fake();
    const out = await claimMilestone(f.deps, { ...base(), hostLane: 'antigravity' });
    expect(out.claimed).toEqual([1, 2, 3]);
    expect(f.calls).toEqual([[1, 'antigravity', 'me'], [2, 'antigravity', 'me'], [3, 'antigravity', 'me']]);
  });
  test('the real flow writes label in-progress:<hostLane> (default claude, or explicit host lane)', async () => {
    const recordLabels = (initial: Record<number, string[]> = {}) => {
      const state: Record<number, string[]> = { 1: [...(initial[1] ?? [])], 2: [...(initial[2] ?? [])], 3: [...(initial[3] ?? [])] };
      const claim: ClaimDeps['claim'] = (issue, lane, user, lease) => {
        const ops: ClaimOps = {
          read: async () => ({ state: 'OPEN', labels: [...state[issue]], assignees: ['me'] }),
          prActivity: async () => null,
          ensureLabel: async () => {},
          labelAdd: async (_i, l) => void state[issue].push(l),
          labelRemove: async () => {},
          assign: async () => {},
          unassign: async () => {},
        };
        return claimIssue(ops, issue, lane, user, lease);
      };
      return { state, claim };
    };

    const def = recordLabels();
    await claimMilestone({ claim: def.claim, remoteBranches: async () => [] }, base());
    expect(def.state).toEqual({ 1: ['in-progress:claude'], 2: ['in-progress:claude'], 3: ['in-progress:claude'] });

    const ag = recordLabels();
    await claimMilestone({ claim: ag.claim, remoteBranches: async () => [] }, { ...base(), hostLane: 'antigravity' });
    expect(ag.state).toEqual({ 1: ['in-progress:antigravity'], 2: ['in-progress:antigravity'], 3: ['in-progress:antigravity'] });
  });
});

describe('queue result', () => {
  const args = base();
  const outcome = { claimed: [1], dropped: [{ issue: 2, reason: 'closed' as const }], unsynced: [3] };
  test('tags claimed entries, sets in-flight, logs drops, leaves issues unedited and mutates nothing', () => {
    const before = structuredClone(args);
    const r = applyClaim(args, outcome, 'T');
    expect(r.issues['1']).toMatchObject({ initiative: 'x', milestone_id: 'M1' });
    expect(r.issues['2'].initiative).toBeUndefined();
    expect(r.initiatives.x.milestones[0]).toMatchObject({ status: 'in-flight', issues: [1, 2, 3], dropped: [{ issue: 2, reason: 'closed', at: 'T' }] });
    expect(args).toEqual(before);
  });
  test('the result passes the write guard', () => {
    const r = applyClaim(args, outcome, 'T');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-'));
    fs.writeFileSync(path.join(dir, 'q.json'), JSON.stringify({ issues: args.issues }));
    fs.writeFileSync(path.join(dir, 'q.json.tmp'), JSON.stringify({ issues: r.issues, initiatives: r.initiatives }));
    expect(validateStateWrite({ tmpPath: path.join(dir, 'q.json.tmp'), livePath: path.join(dir, 'q.json'), entityKey: 'issues' }).ok).toBe(true);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  test('every listed issue dropped closes the milestone and claims nothing', async () => {
    const f = fake({ 1: 'CLOSED', 2: 'CLOSED', 3: 'CLOSED' });
    const out = await claimMilestone(f.deps, base());
    expect(out.claimed).toEqual([]);
    expect(applyClaim(args, out, 'T').initiatives.x.milestones[0].status).toBe('closed');
  });
  test('a one-issue milestone dropped for claimed-elsewhere stays pending and can be retried, claimed, or closed later', async () => {
    const one = base({ 1: entry() }, ini({}, { issues: [1] }));
    const f = fake({ 1: 'HELD' });
    const out = await claimMilestone(f.deps, one);
    expect(out).toEqual({ claimed: [], dropped: [{ issue: 1, reason: 'claimed-elsewhere' }], unsynced: [] });
    const held = applyClaim(one, out, 'T1');
    expect(held.initiatives.x.milestones[0]).toEqual({ id: 'M1', issues: [1], status: 'pending', dropped: [{ issue: 1, reason: 'claimed-elsewhere', at: 'T1' }] });

    // Retry while still held: no duplicate claimed-elsewhere drop, milestone stays pending.
    const stillHeld = await claimMilestone(fake({ 1: 'HELD' }).deps, { ...one, initiatives: held.initiatives });
    expect(stillHeld).toEqual({ claimed: [], dropped: [], unsynced: [] });
    expect(applyClaim({ ...one, initiatives: held.initiatives }, stillHeld, 'T2').initiatives.x.milestones[0]).toEqual(held.initiatives.x.milestones[0]);

    // Retry once the rival releases: claims the issue, clears the stale claimed-elsewhere entry, and flips to in-flight.
    const freed = await claimMilestone(fake().deps, { ...one, initiatives: held.initiatives });
    expect(freed).toEqual({ claimed: [1], dropped: [], unsynced: [] });
    const claimed = applyClaim({ ...one, initiatives: held.initiatives }, freed, 'T3');
    expect(claimed.issues['1']).toMatchObject({ initiative: 'x', milestone_id: 'M1' });
    expect(claimed.initiatives.x.milestones[0]).toEqual({ id: 'M1', issues: [1], status: 'in-flight' });

    // Retry if the issue closed instead: replaces claimed-elsewhere with closed and closes the milestone.
    const closedOut = await claimMilestone(fake({ 1: 'CLOSED' }).deps, { ...one, initiatives: held.initiatives });
    expect(closedOut).toEqual({ claimed: [], dropped: [{ issue: 1, reason: 'closed' }], unsynced: [] });
    const closed = applyClaim({ ...one, initiatives: held.initiatives }, closedOut, 'T4');
    expect(closed.initiatives.x.milestones[0]).toEqual({ id: 'M1', issues: [1], status: 'closed', dropped: [{ issue: 1, reason: 'closed', at: 'T4' }] });
  });
  test('claiming a previously claimed-elsewhere issue keeps other permanent drops in m.dropped', async () => {
    const prior = ini({}, { issues: [1, 2], status: 'pending', dropped: [{ issue: 1, reason: 'claimed-elsewhere', at: 'T1' }, { issue: 2, reason: 'closed', at: 'T1' }] });
    const args2 = base({ 1: entry(), 2: entry({ status: 'merged' }) }, prior);
    const out = await claimMilestone(fake().deps, args2);
    expect(out).toEqual({ claimed: [1], dropped: [], unsynced: [] });
    const next = applyClaim(args2, out, 'T2');
    expect(next.initiatives.x.milestones[0]).toEqual({ id: 'M1', issues: [1, 2], status: 'in-flight', dropped: [{ issue: 2, reason: 'closed', at: 'T1' }] });
  });
  test('a re-run skips a recorded drop with no forge call and repeats no drop', async () => {
    const f = fake();
    const recorded = ini({}, { status: 'in-flight', dropped: [{ issue: 2, reason: 'closed', at: 'T' }] });
    const out = await claimMilestone(f.deps, base(undefined, recorded));
    expect(f.calls.map((c) => c[0])).toEqual([1, 3]);
    expect(applyClaim(base(undefined, recorded), out, 'U').initiatives.x.milestones[0].dropped).toHaveLength(1);
  });
  test('an issue absent from the queue is unsynced, neither claimed nor dropped', async () => {
    const f = fake();
    const out = await claimMilestone(f.deps, base({ 1: entry(), 2: entry() }));
    expect(out).toMatchObject({ claimed: [1, 2], dropped: [], unsynced: [3] });
  });
});

describe('eligibility', () => {
  const refuse = async (a: ReturnType<typeof base>, match: string) => {
    const f = fake();
    await expect(claimMilestone(f.deps, a)).rejects.toThrow(match);
    expect(f.calls).toEqual([]);
    expect(f.probes()).toBe(0);
  };
  test('initiative not active', () => refuse(base(undefined, ini({ status: 'proposed' })), 'not active'));
  test.each(['merged', 'closed'])('milestone %s', (status) => refuse(base(undefined, ini({}, { status })), status));
  test('an open dependency', () => refuse(base(undefined, ini({}, { depends_on: ['M0'] })), 'waits on M0'));
  test.each([
    ['closed', { status: 'closed' }],
    ['whose issue is done', { status: 'pending' }],
  ])('a parent %s no longer refuses', async (_, parent) => {
    const initiatives = ini({ milestones: [{ id: 'M0', issues: [9], ...parent }, { id: 'M1', issues: [1], status: 'pending', depends_on: ['M0'] }] });
    expect((await claimMilestone(fake().deps, base({ 1: entry(), 9: entry({ status: 'closed' }) }, initiatives))).claimed).toEqual([1]);
  });
  test('an unknown milestone', () => refuse({ ...base(), milestone: 'M7' }, 'unknown'));
});

describe('reusableArtifacts', () => {
  let dir: string;
  beforeEach(() => void (dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ra-'))));
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
  test('lists the plan, design note and staged manifest that exist, in order', () => {
    fs.mkdirSync(path.join(dir, 'plans'));
    fs.mkdirSync(path.join(dir, 'staged/5'), { recursive: true });
    for (const f of ['staged/5/manifest.json', 'plans/issue-5-design.md', 'plans/issue-5.md']) fs.writeFileSync(path.join(dir, f), '');
    expect(reusableArtifacts(dir, 5)).toEqual(['plans/issue-5.md', 'plans/issue-5-design.md', 'staged/5/manifest.json'].map((p) => path.join(dir, p)));
  });
  test('falls back to the committed plan when no working file is left', () => {
    const plan = path.join(dir, 'documentation/plans/plan-a.md');
    fs.mkdirSync(path.dirname(plan), { recursive: true });
    fs.writeFileSync(plan, '---\nissue: #5\n---\n# Plan\n');
    expect(reusableArtifacts(path.join(dir, '.blackhole'), 5)).toEqual([plan]);
  });
  test('omits absent files', () => expect(reusableArtifacts(dir, 6)).toEqual([]));
});
