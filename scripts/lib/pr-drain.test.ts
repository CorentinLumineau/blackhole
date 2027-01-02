import { describe, expect, test } from 'bun:test';
import type { Initiative, InitiativeMilestone, OwnerDecision, QueueIssue } from './campaign-status/types.ts';
import { prRow } from './campaign-status/forge-fake.ts';
import type { ForgePr } from './forge-adapter/types.ts';
import { drainMilestones, drainMilestonesError, openDrainIds, prHolds, settleDrains, type DrainView } from './pr-drain.ts';

const NOW = '2026-12-22T12:00:00.000Z';
const hoursAgo = (h: number): string => new Date(Date.parse(NOW) - h * 3_600_000).toISOString();
const pr = (number: number, over: Partial<ForgePr> = {}): ForgePr => prRow(number, { headRefName: `claude/issue-${number}`, createdAt: hoursAgo(72), updatedAt: hoursAgo(48), ...over });
const view = (open: ForgePr[], over: Partial<DrainView> = {}): DrainView => ({ open, held: new Set(), running: new Set(), now: NOW, ...over });
const milestone = (drain: InitiativeMilestone['drain'], over: Partial<InitiativeMilestone> = {}): InitiativeMilestone => ({ id: 'D1', issues: [1], status: 'pending', ...(drain ? { drain } : {}), ...over });
const active = (...milestones: InitiativeMilestone[]): Record<string, Initiative> => ({ a: { topic: 'T', status: 'active', milestones } });
const blockers = (drain: InitiativeMilestone['drain'], v: DrainView): number[] | undefined => settleDrains(active(milestone(drain)), v).drains[0]?.open;

describe('the --drain file', () => {
  const file = [{ id: 'D1', issues: [7], drain: { prs: [70] } }];

  test('becomes pending milestones that wait on nothing', () => {
    expect(drainMilestonesError(file)).toBeNull();
    expect(drainMilestones(file)).toEqual([{ id: 'D1', issues: [7], depends_on: [], pr: null, status: 'pending', drain: { prs: [70] } }]);
  });

  test.each([
    [{}, 'not a non-empty list'],
    [[], 'not a non-empty list'],
    [[{ ...file[0], id: 'M1' }], 'id "M1" is not D<number>'],
    [[file[0], file[0]], 'id "D1" is there twice'],
    [[{ ...file[0], status: 'merged' }], 'unknown field "status"'],
    [[{ id: 'D1', drain: { prs: [70] } }], 'D1 has no issues'],
    [[{ id: 'D1', issues: [7] }], 'D1 drain is not an object'],
  ])('refuses %j', (raw, reason) => expect(drainMilestonesError(raw)).toContain(reason));
});

describe('settleDrains, listed pull requests', () => {
  test('an open one keeps the milestone open whatever its age', () => {
    const fresh = pr(70, { createdAt: hoursAgo(1), updatedAt: hoursAgo(1) });
    const input = active(milestone({ prs: [70, 71] }));
    const r = settleDrains(input, view([fresh]));
    expect(r.drains).toEqual([{ initiative: 'a', milestone: 'D1', open: [70] }]);
    expect(r.initiatives).toEqual(input);
  });

  test('one that merged or closed is no longer in the open list, and the milestone closes', () => {
    const input = active(milestone({ prs: [70, 71] }));
    const r = settleDrains(input, view([]));
    expect(r.drains).toEqual([{ initiative: 'a', milestone: 'D1', open: [] }]);
    expect(r.initiatives.a!.milestones[0]!.status).toBe('closed');
    expect(input.a!.milestones[0]!.status).toBe('pending');
  });

  test('one that waits on the owner does not block', () => {
    expect(blockers({ prs: [70] }, view([pr(70)], { held: new Set([70]) }))).toEqual([]);
  });

  test('an unlisted pull request is not its business', () => {
    expect(blockers({ prs: [70] }, view([pr(71)]))).toEqual([]);
  });
});

describe('settleDrains, stale_hours', () => {
  const stale = { stale_hours: 24 };

  test('an open agent pull request with no activity for longer than that blocks', () => {
    expect(blockers(stale, view([pr(70)]))).toEqual([70]);
  });

  test.each([
    ['younger than the limit', pr(70, { createdAt: hoursAgo(2), updatedAt: hoursAgo(1) }), {}],
    ['old but updated inside the limit', pr(70, { updatedAt: hoursAgo(3) }), {}],
    ['with a worker running on it', pr(70), { running: new Set([70]) }],
    ['waiting on the owner', pr(70), { held: new Set([70]) }],
    ['on a branch of no agent lane', pr(70, { headRefName: 'fix/typo' }), {}],
    ['from a fork', pr(70, { headRepoIsFork: true }), {}],
  ])('one %s does not', (_name, row, over) => expect(blockers(stale, view([row], over))).toEqual([]));

  test('the branch of a configured lane is an agent branch', () => {
    const row = pr(70, { headRefName: 'nightly/issue-7' });
    expect(blockers(stale, view([row]))).toEqual([]);
    expect(blockers(stale, view([row], { lane: 'nightly' }))).toEqual([70]);
  });

  test('one whose times the forge does not report counts as stale', () => {
    expect(blockers(stale, view([pr(70, { createdAt: null, updatedAt: null })]))).toEqual([70]);
  });

  test('both conditions hold together and name each pull request once', () => {
    expect(blockers({ prs: [71, 70], stale_hours: 24 }, view([pr(70), pr(71, { updatedAt: hoursAgo(1) }), pr(72)]))).toEqual([70, 71, 72]);
  });
});

describe('settleDrains, which milestones it judges', () => {
  test('only an open drain milestone of an active initiative', () => {
    const drain = { prs: [70] };
    const initiatives = {
      ...active(milestone(undefined, { id: 'M1' }), milestone(drain, { id: 'D1', status: 'closed' }), milestone(drain, { id: 'D2', status: 'in-flight' })),
      b: { topic: 'B', status: 'paused', pause_reason: 'x', milestones: [milestone(drain)] },
    };
    const r = settleDrains(initiatives, view([]));
    expect(r.drains).toEqual([{ initiative: 'a', milestone: 'D2', open: [] }]);
    expect(r.initiatives.b).toEqual(initiatives.b);
  });

  test('one that waits on another milestone stays open until that one is over', () => {
    const r = settleDrains(active(milestone({ prs: [70] }), milestone({ stale_hours: 24 }, { id: 'D2', depends_on: ['D1'] })), view([pr(70, { updatedAt: hoursAgo(1) })]));
    expect(r.drains).toEqual([{ initiative: 'a', milestone: 'D1', open: [70] }]);
    expect(r.initiatives.a!.milestones.map((m) => m.status)).toEqual(['pending', 'pending']);
  });

  test('openDrainIds names the ones still open', () => {
    expect(openDrainIds([milestone(undefined, { id: 'M1' }), milestone({ prs: [1] }), milestone({ prs: [2] }, { id: 'D2', status: 'closed' })])).toEqual(['D1']);
  });
});

describe('prHolds', () => {
  const decision: OwnerDecision = { id: 'PD-1', date: '2026-12-17', text: 'hold', answer: 'hold until the suite is complete', refs: [70] };
  const issues: Record<string, QueueIssue> = {
    '7': { status: 'ready', phase: 'review', pr: 70 },
    '8': { status: 'in-flight', pr: 80, dispatch: { receipt_id: 'r', role: 'implementer', step: 'fix-round', at: NOW } } as QueueIssue,
    '9': { status: 'ready', phase: 'review', pr: 90, notes: 'awaiting-user: PD-9' },
    '10': { status: 'ready', phase: 'review', pr: 100 },
  };
  const heldOf = (entries: Record<string, QueueIssue>, open: ForgePr[], over: { decisions?: OwnerDecision[]; config?: object; initiatives?: Record<string, Initiative> } = {}): number[] =>
    [...prHolds({ issues: entries, initiatives: over.initiatives }, over.decisions ?? [], open, over.config ?? {}).held].sort((a, b) => a - b);

  test('reads owner holds from the notes, from an answered hold and from the gate label, and running workers from the dispatch stamp', () => {
    const open = [pr(70), pr(80), pr(90), pr(100), pr(110, { labels: ['needs-owner'] }), pr(120, { labels: ['needs-owner', 'owner-approved'] })];
    expect(heldOf(issues, open, { decisions: [decision] })).toEqual([70, 90, 110]);
    expect([...prHolds({ issues }, [decision], open, {}).running]).toEqual([80]);
  });

  test('a later answer that is no hold releases the pull request, named by itself or by its issue', () => {
    const later = (refs: number[]) => [decision, { ...decision, id: 'PD-2', answer: 'merge it', refs }];
    expect(heldOf({ '7': issues['7']! }, [pr(70)], { decisions: later([70]) })).toEqual([]);
    expect(heldOf({ '7': issues['7']! }, [pr(70)], { decisions: later([7]) })).toEqual([]);
  });

  test('a later answer about another issue of the same pull request does not', () => {
    const decisions = [{ ...decision, refs: [7] }, { ...decision, id: 'PD-2', answer: 'close as duplicate', refs: [8] }];
    expect(heldOf({ '7': { status: 'ready', pr: 70 }, '8': { status: 'closed', pr: 70 } }, [pr(70)], { decisions })).toEqual([70]);
  });

  test('the configured gate labels replace the defaults', () => {
    const config = { decisions: { owner_gate: { pending_label: 'ask-me', approved_label: 'go' } } };
    const open = [pr(1, { labels: ['ask-me'] }), pr(2, { labels: ['ask-me', 'go'] }), pr(3, { labels: ['needs-owner'] })];
    expect(heldOf({}, open, { config })).toEqual([1]);
  });

  test.each(['needs-chef: security', 'delivered-at-LGTM (leave-open)', 'needs-owner: merge', 'awaiting-ruling-recheck', 'blocked-escalated:Permanent:x'])('a pull request noted %s waits on the owner', (notes) => {
    expect(heldOf({ '7': { status: 'blocked', pr: 70, notes } }, [pr(70)])).toEqual([70]);
  });

  test('a cycle note left behind by an unblock does not', () => {
    const entry = (status: string): QueueIssue => ({ status, pr: 70, route: {}, notes: 'merge-order cycle with #8', last_review: { status: 'changes_requested' } }) as unknown as QueueIssue;
    expect(heldOf({ '7': entry('blocked') }, [pr(70)])).toEqual([70]);
    expect(heldOf({ '7': entry('in-flight') }, [pr(70)])).toEqual([]);
  });

  test('a note that says someone is on it, with no worker stamp, does not count as running', () => {
    const entry = { status: 'blocked', pr: 70, route: {}, notes: 'investigator-escalated', last_review: { status: 'changes_requested' } } as unknown as QueueIssue;
    expect([...prHolds({ issues: { '7': entry } }, [], [pr(70)], {}).running]).toEqual([]);
  });

  test.each(['another lane: cursor', 'waiting-on-trunk-fix', 'ci-red'])('one noted %s does not', (notes) => {
    expect(heldOf({ '7': { status: 'ready', pr: 70, notes } }, [pr(70)])).toEqual([]);
  });

  test('the needs-chef label counts on a pull request with no queue entry', () => {
    expect(heldOf({}, [pr(70, { labels: ['needs-chef'] }), pr(71)])).toEqual([70]);
  });

  test('one of a paused initiative waits on the owner, unless only its merge is left', () => {
    const entry = { status: 'ready', pr: 70, initiative: 'b', milestone_id: 'M1' };
    const mergeable = { ...entry, pr: 71, route: { path: 'direct' }, last_review: { status: 'approved' } } as unknown as QueueIssue;
    const b = (status: string) => ({ b: { topic: 'B', status, milestones: [milestone(undefined, { id: 'M1', issues: [7, 8] })] } });
    expect(heldOf({ '7': entry, '8': mergeable }, [pr(70), pr(71)], { initiatives: b('paused') })).toEqual([70]);
    expect(heldOf({ '7': entry, '8': mergeable }, [pr(70), pr(71)], { initiatives: b('active') })).toEqual([]);
  });

  test('merge_hold counts', () => {
    expect(heldOf({ '7': { status: 'ready', pr: 70, merge_hold: true }, '8': { status: 'ready', pr: 80, merge_hold: false } }, [pr(70), pr(80)])).toEqual([70]);
  });

  test('a hold reaches the whole stack above it, by the recorded edges or by the base branches, and nothing below', () => {
    const open = [pr(69), pr(70, { labels: ['needs-owner'] }), pr(71), pr(72), pr(73, { baseRefName: 'claude/issue-72' })];
    const entries = { '7': { status: 'ready', pr: 70, stacked_on_pr: 69 }, '8': { status: 'ready', pr: 71, stacked_on_pr: 70 }, '9': { status: 'ready', pr: 72, stacked_on: 8 } };
    expect(heldOf(entries, open)).toEqual([70, 71, 72, 73]);
  });

  test.each([
    ['a fork whose head is named like the base', pr(200, { headRefName: 'main', headRepoIsFork: true, labels: ['needs-owner'] }), 'main'],
    ['a promotion from the base', pr(200, { headRefName: 'dev', baseRefName: 'main', labels: ['needs-owner'] }), 'dev'],
  ])('%s is no stack parent', (_name, held, baseRefName) => {
    expect(heldOf({}, [held, pr(70, { baseRefName })])).toEqual([200]);
  });

  test('one that merges after an issue whose merged slice waits on the owner counts', () => {
    const entries = { '7': { status: 'ready', pr: 70, merge_after: [8] }, '8': { status: 'blocked', pr: 80, notes: 'linked-pr-landed #80' } };
    expect(heldOf(entries, [pr(70)])).toContain(70);
  });

  describe('of a gated batch', () => {
    const entry = (over: object): QueueIssue => ({ status: 'ready', route: { path: 'direct' }, ...over }) as unknown as QueueIssue;
    const approved = (n: number, over: object = {}): QueueIssue => entry({ pr: n, last_review: { status: 'approved' }, ...over });
    const batch = { merge_mode: 'gated-batch' };
    const open = [pr(70), pr(80)];

    test.each<[string, QueueIssue]>([
      ['in review', entry({ pr: 80 })],
      ['in review and stacked on it', entry({ pr: 80, stacked_on: 7 })],
      ['in a fix round and merging after it', entry({ pr: 80, merge_after: [7], last_review: { status: 'changes_requested' } })],
    ])('an approved one waits, one %s does not', (_name, other) => {
      expect(heldOf({ '7': approved(70), '8': other }, open, { config: batch })).toEqual([70]);
      expect(heldOf({ '7': approved(70), '8': other }, open, { config: { merge_mode: 'immediate' } })).toEqual([]);
    });

    test('an approved one waits for an issue with no pull request yet', () => {
      expect(heldOf({ '7': approved(70), '8': entry({}) }, open, { config: batch })).toEqual([70]);
    });

    test('an approved one does not wait for an issue the owner has not accepted', () => {
      expect(heldOf({ '7': approved(70), '8': entry({ status: 'blocked', awaiting_acceptance: true }) }, open, { config: batch })).toEqual([]);
    });

    test('none waits once every issue in scope is approved or done', () => {
      expect(heldOf({ '7': approved(70), '8': approved(80, { merge_after: [7] }), '9': entry({ status: 'merged' }) }, open, { config: batch })).toEqual([]);
    });

    test('a group pull request is approved once one of its issues is', () => {
      const group = { '7': approved(70), '8': entry({ pr: 70 }) };
      expect(heldOf(group, open, { config: batch })).toEqual([]);
      expect(heldOf({ ...group, '9': entry({}) }, open, { config: batch })).toEqual([70]);
    });

    test('a finished issue does not approve the group pull request for the one still in review', () => {
      const group = { '7': approved(70, { status: 'merged' }), '8': entry({ pr: 70 }), '9': approved(80) };
      expect(heldOf(group, open, { config: batch })).toEqual([80]);
    });

    test.each<[string, Record<string, QueueIssue>, number[]]>([
      ['with no queue entry', {}, [70, 80]],
      ['of a done issue', { '8': entry({ status: 'closed', pr: 80 }) }, [70, 80]],
      ['approved in another lane', { '8': approved(80, { notes: 'another lane: cursor' }) }, [70, 80]],
      ['in review in another lane', { '8': entry({ pr: 80, notes: 'another lane: cursor' }) }, [70]],
    ])('a stack child %s waits with its parent only when nothing else is left to do on it', (_name, child, held) => {
      const stack = [pr(70), pr(80, { baseRefName: pr(70).headRefName })];
      expect(heldOf({ '7': approved(70), '9': entry({}), ...child }, stack, { config: batch })).toEqual(held);
    });

    test.each<[string, object, object, object]>([
      ['milestone', { scope_milestone: 'v1' }, { milestone: 'v1' }, { milestone: 'v2' }],
      ['label', { scope_labels: ['core'] }, { labels: ['core'] }, { labels: ['docs'] }],
    ])('an unapproved issue outside the %s scope holds nothing', (_name, scope, inside, outside) => {
      expect(heldOf({ '7': approved(70, inside), '8': entry(outside) }, open, { config: { ...batch, ...scope } })).toEqual([]);
      expect(heldOf({ '7': approved(70, inside), '8': entry(inside) }, open, { config: { ...batch, ...scope } })).toEqual([70]);
    });
  });

  test('one that merges after an issue with no pull request yet, or after a held one, counts; after one that can move it does not', () => {
    const after = (...merge_after: number[]) => ({ '7': { status: 'ready', pr: 70, merge_after }, '8': { status: 'ready' }, '9': { status: 'ready', pr: 90 }, '10': { status: 'merged', pr: 100 } });
    const open = [pr(70), pr(90)];
    expect(heldOf(after(8), open)).toEqual([70]);
    expect(heldOf(after(9, 10), open)).toEqual([]);
    expect(heldOf(after(9), [pr(70), pr(90, { labels: ['needs-owner'] })])).toEqual([70, 90]);
  });

  test.each<[string, Record<string, QueueIssue>, number[]]>([
    ['of no queue entry', {}, [70]],
    ['of a done entry', { '7': { status: 'closed', pr: 70 } }, [70]],
    ['of an entry another lane holds', { '7': { status: 'ready', pr: 70, notes: 'another lane: cursor' } }, [70]],
    ['named by its issue', { '7': { status: 'closed', pr: 70 } }, [7]],
  ])('an answered hold counts for a pull request %s', (_name, entries, refs) => {
    expect(heldOf(entries, [pr(70)], { decisions: [{ ...decision, refs }] })).toEqual([70]);
  });

  test('a cross-repo queue entry with a colliding PR number never marks this repo PR held or running (#4077)', () => {
    const entries: Record<string, QueueIssue> = {
      '1': { status: 'in-flight', pr: 10 },
      'other/repo#42': { status: 'blocked', pr: 10, notes: 'awaiting-user: owner decision needed' },
      'other/repo#43': { status: 'in-flight', pr: 11, dispatch: { receipt_id: 'r', role: 'implementer', step: 'implement', at: '2026-11-17T10:00:00Z' } },
    };
    const { held, running } = prHolds({ issues: entries }, [], [pr(10), pr(11)], {});
    expect([...held]).toEqual([]);
    expect([...running]).toEqual([]);
  });
});
