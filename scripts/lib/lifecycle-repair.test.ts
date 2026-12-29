import { describe, expect, test } from 'bun:test';
import type { Initiative, QueueIssue } from './campaign-status/types.ts';
import { queueRefusals } from './lifecycle.ts';
import { releaseMilestone, repairOrphans, settleInitiatives, type RepairView } from './lifecycle-repair.ts';
import { planWave } from './pareto-order.ts';

const NOW = '2026-12-01T12:00:00.000Z';
const ago = (minutes: number): string => new Date(Date.parse(NOW) - minutes * 60_000).toISOString();
const ms = (minutes: number): number => Date.parse(ago(minutes));
const stamp = (minutes: number, role = 'implementer') => ({ receipt_id: 'r', role, step: 'implement', at: ago(minutes) });
const view = (over: Partial<RepairView> = {}): RepairView => ({ now: NOW, activityAt: () => null, ...over });

describe('repairOrphans: an issue whose worker was lost', () => {
  const lost: QueueIssue = { status: 'in-flight', phase: 'implement', pr: null, dispatch: stamp(180), route: { plan_mode: 'quick' }, pareto: { gain: 8, effort: 2, priority: 72 } };

  test('returns to ready with its phase, so finished phases are not done again', () => {
    const { issues, orphans } = repairOrphans({ '7': lost }, view());
    expect(issues['7']).toEqual({ status: 'ready', phase: 'implement', pr: null, route: { plan_mode: 'quick' }, pareto: lost.pareto });
    expect(orphans).toEqual([{ issue: 7, role: 'implementer', status: 'ready', idle_minutes: 180 }]);
    expect(queueRefusals({ issues: { '7': lost } }, { issues })).toEqual([]);
  });

  test('frees the slot it held, and the next wave continues at implement', () => {
    const { issues } = repairOrphans({ '7': lost }, view());
    const wave = (all: Record<string, QueueIssue>) => planWave({ campaigns: [{ repo: 'acme/widgets', issues: all }], parallelMax: 1 });
    expect(wave({ '7': lost }).slots).toBe(0);
    const next = wave(issues);
    expect(next.slots).toBe(1);
    expect(next.units.map((u) => [u.issue, u.kind, u.step])).toEqual([[7, 'continue', 'implement']]);
  });

  test('keeps its pull request and stays in flight: only the stamp goes', () => {
    const { issues, orphans } = repairOrphans({ '7': { ...lost, pr: 70, phase: 'review' } }, view());
    expect(issues['7']).toMatchObject({ status: 'in-flight', phase: 'review', pr: 70 });
    expect(issues['7'].dispatch).toBeUndefined();
    expect(orphans[0].status).toBe('in-flight');
  });

  test.each([
    ['a stamp younger than the lease', { dispatch: stamp(119) }, view()],
    ['a worktree that changed since', {}, view({ activityAt: () => ms(5) })],
    ['a pull request that changed since', { pr: 70 }, view({ prUpdatedAt: () => ago(5) })],
  ])('%s keeps the worker', (_name, over, v) => {
    const entry = { ...lost, ...over };
    expect(repairOrphans({ '7': entry }, v)).toEqual({ issues: { '7': entry }, orphans: [], unproven: [] });
  });

  test('is freed after ten quiet minutes once its session is proven gone, not while its worktree still moves', () => {
    const entry = { ...lost, dispatch: stamp(30) };
    const gone = { ownerGone: (at: number) => at === ms(30) };
    expect(repairOrphans({ '7': entry }, view(gone)).orphans).toHaveLength(1);
    expect(repairOrphans({ '7': entry }, view({ ...gone, activityAt: () => ms(3) })).orphans).toEqual([]);
    expect(repairOrphans({ '7': entry }, view()).orphans).toEqual([]);
  });

  test('an issue another holder holds is not freed, even when a session of this campaign is proven gone', () => {
    const entry = { ...lost, dispatch: stamp(30) };
    expect(repairOrphans({ '7': entry }, view({ ownerGone: () => true, heldElsewhere: () => true })).orphans).toEqual([]);
  });

  test('a grouped member follows its lead', () => {
    const group = { group_id: 'g', group_lead: 7, group_members: [7, 8] };
    const members = (at: number) => ({ '7': { ...lost, ...group, dispatch: stamp(at) }, '8': { status: 'in-flight', phase: 'implement', ...group } });
    expect(repairOrphans(members(10), view())).toMatchObject({ orphans: [], unproven: [] });
    expect(repairOrphans(members(180), view()).orphans.map((o) => [o.issue, o.status])).toEqual([[7, 'ready'], [8, 'ready']]);
  });

  test('one with nothing to date it is reported, not guessed; a quiet worktree dates it', () => {
    const bare: QueueIssue = { status: 'in-flight', phase: 'plan' };
    expect(repairOrphans({ '7': bare }, view())).toEqual({ issues: { '7': bare }, orphans: [], unproven: [7] });
    expect(repairOrphans({ '7': bare }, view({ activityAt: () => ms(150) })).issues['7'].status).toBe('ready');
  });

  test('a blocked entry loses only its stamp, and a finished one is left alone', () => {
    const blocked = { ...lost, status: 'blocked', notes: 'awaiting-user-clarification' };
    const { issues } = repairOrphans({ '7': blocked, '8': { ...lost, status: 'merged', phase: 'done' } }, view());
    expect(issues['7']).toEqual({ status: 'blocked', phase: 'implement', pr: null, route: { plan_mode: 'quick' }, pareto: lost.pareto, notes: 'awaiting-user-clarification' });
    expect(issues['8'].dispatch).toBeDefined();
  });
});

const milestone = (id: string, issues: number[], status = 'in-flight', over = {}) => ({ id, issues, status, ...over });
const initiative = (milestones: Initiative['milestones'], over: Partial<Initiative> = {}): Record<string, Initiative> => ({ a: { topic: 't', status: 'active', milestones, ...over } });
const statusOf = (r: { initiatives: Record<string, Initiative> }) => [r.initiatives.a.status, ...r.initiatives.a.milestones.map((m) => m.status)];
const done = (status = 'merged'): QueueIssue => ({ status, phase: 'done' });

describe('settleInitiatives', () => {
  test.each([
    ['merged once one of its issues did', { '1': done(), '2': done('closed') }, 'merged'],
    ['closed when none did', { '1': done('closed'), '2': done('closed') }, 'closed'],
    ['closed when the merged one had moved to another milestone', { '1': { ...done(), initiative: 'b', milestone_id: 'M1' }, '2': done('closed') }, 'closed'],
  ])('a milestone with no issue left is %s', (_name, issues, status) => {
    const before = initiative([milestone('M1', [1, 2]), milestone('M2', [3], 'pending')]);
    const r = settleInitiatives(before, issues);
    expect(statusOf(r)).toEqual(['active', status, 'pending']);
    expect(r.moved).toEqual([{ initiative: 'a', milestone: 'M1', status: status as 'merged' }]);
    expect(queueRefusals({ initiatives: before }, { initiatives: r.initiatives })).toEqual([]);
  });

  test('an in-flight milestone nobody holds is pending again; a worker, a pull request or a claim label holds it', () => {
    const settle = (entry: QueueIssue) => statusOf(settleInitiatives(initiative([milestone('M1', [1])]), { '1': entry }))[1];
    expect(settle({ status: 'ready', phase: 'implement' })).toBe('pending');
    expect(settle({ status: 'in-flight' })).toBe('in-flight');
    expect(settle({ status: 'ready', pr: 9 })).toBe('in-flight');
    expect(settle({ status: 'blocked', dispatch: stamp(1) })).toBe('in-flight');
    expect(settle({ status: 'ready', labels: ['in-progress:claude'] })).toBe('in-flight');
  });

  test('an issue the queue does not know yet keeps its milestone open', () => {
    expect(statusOf(settleInitiatives(initiative([milestone('M1', [1, 2], 'pending')]), { '1': done() }))).toEqual(['active', 'pending']);
  });

  test('the last milestone finishes the initiative, unless a loop of it goes on', () => {
    const one = initiative([milestone('M1', [1])]);
    expect(settleInitiatives(one, { '1': done() }).finished).toEqual(['a']);
    expect(statusOf(settleInitiatives(one, { '1': done() }, (id) => id === 'a'))).toEqual(['active', 'merged']);
  });

  test('a perpetual one stays active and asks for a new design once an issue is free', () => {
    const forever = initiative([milestone('M1', [1])], { perpetual: true });
    const r = settleInitiatives(forever, { '1': done(), '2': { status: 'ready' } });
    expect(statusOf(r)).toEqual(['active', 'merged']);
    expect(r).toMatchObject({ finished: [], replan: ['a'] });
    expect(settleInitiatives(forever, { '1': done() }).replan).toEqual([]);
    const held = { '1': done(), '2': { status: 'ready', labels: ['wait'] } as QueueIssue };
    expect(settleInitiatives(forever, held, undefined, ['wait']).replan).toEqual([]);
    const judged = { '1': done(), '2': { status: 'ready', notes: 'awaiting-user: PD-1 hold' } as QueueIssue };
    expect(settleInitiatives(forever, { '1': done(), '2': { status: 'ready' } }, undefined, [], judged).replan).toEqual([]);
  });

  test('judged holds do not mask a foreign-lane note when deciding whether an in-flight milestone is abandoned', () => {
    const raw = { '1': { status: 'blocked', notes: 'another lane: in-progress:cursor', labels: ['in-progress:cursor'] } as QueueIssue };
    const judged = { '1': { ...raw['1'], notes: `${raw['1'].notes}; awaiting-user: PD-1 hold` } };
    const r = settleInitiatives(initiative([milestone('M1', [1])]), raw, undefined, [], judged);
    expect(r.moved).toEqual([{ initiative: 'a', milestone: 'M1', status: 'pending' }]);
  });

  test('a paused initiative still closes its milestones and stays paused; a proposed one is not touched', () => {
    expect(statusOf(settleInitiatives(initiative([milestone('M1', [1])], { status: 'paused', pause_reason: 'x' }), { '1': done() }))).toEqual(['paused', 'merged']);
    expect(statusOf(settleInitiatives(initiative([milestone('M1', [1], 'pending')], { status: 'proposed' }), { '1': done() }))).toEqual(['proposed', 'pending']);
  });

  test('a drain milestone ends by its own condition only', () => {
    expect(statusOf(settleInitiatives(initiative([milestone('D1', [1], 'pending', { drain: { prs: [5] } })]), { '1': done() }))).toEqual(['active', 'pending']);
  });
});

describe('releaseMilestone', () => {
  const claimed = (over: QueueIssue): QueueIssue => ({ initiative: 'a', milestone_id: 'M1', ...over });

  test('gives back what nobody works on, and the milestone with it', () => {
    const issues = { '1': claimed({ status: 'ready', phase: 'implement' }), '2': claimed(done()), '3': { status: 'ready' } };
    const r = releaseMilestone(issues, initiative([milestone('M1', [1, 2])]), 'a', 'M1');
    expect(r).toMatchObject({ released: [1, 2], kept: [] });
    expect(r.issues).toEqual({ ...issues, '1': { status: 'ready', phase: 'implement' } });
    expect(statusOf(r)).toEqual(['active', 'pending']);
  });

  test('an open pull request or a worker holds the milestone', () => {
    const issues = { '1': claimed({ status: 'in-flight', pr: 9 }), '2': claimed({ status: 'ready' }) };
    const r = releaseMilestone(issues, initiative([milestone('M1', [1, 2])]), 'a', 'M1');
    expect(r).toMatchObject({ released: [2], kept: [1] });
    expect(r.issues['1']).toEqual(issues['1']);
    expect(statusOf(r)).toEqual(['active', 'in-flight']);
  });

  test('after its last merge the milestone is merged', () => {
    expect(statusOf(releaseMilestone({ '1': claimed(done()) }, initiative([milestone('M1', [1])]), 'a', 'M1'))).toEqual(['active', 'merged']);
  });
});

describe('repairOrphans cross-repo entries (#4077)', () => {
  test('leaves cross-repo in-flight entries untouched and never reports NaN in orphans or unproven', () => {
    const bare: QueueIssue = { status: 'in-flight', pr: null };
    const stamped: QueueIssue = {
      status: 'in-flight',
      pr: null,
      dispatch: { receipt_id: 'r', role: 'implementer', step: 'implement', at: '2026-11-17T00:00:00Z' },
    };
    const issues: Record<string, QueueIssue> = {
      '1': { status: 'ready', pr: null },
      'other/repo#42': bare,
      'other/repo#43': stamped,
    };
    const res = repairOrphans(issues, { now: '2026-11-17T12:00:00Z', activityAt: () => null });
    expect(res.orphans).toEqual([]);
    expect(res.unproven).toEqual([]);
    expect(res.issues['other/repo#42']).toEqual(bare);
    expect(res.issues['other/repo#43']).toEqual(stamped);
  });
});
