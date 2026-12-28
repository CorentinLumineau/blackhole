import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { asHeld, TEXT_CHANGED } from './author-trust.ts';
import type { QueueIssue } from './campaign-status/types.ts';
import { makeTempDir } from './fs.ts';
import { planDemoteGroup, planRecordGroup, planSplitMember } from './record-group.ts';
import { groupError, validateStateWrite } from './state-write-guard.ts';
import { receiptId, type Receipt } from './wave-plan.ts';

let campaignDir: string;
beforeEach(() => {
  campaignDir = makeTempDir('record-group-lib');
  fs.writeFileSync(path.join(campaignDir, 'config.json'), JSON.stringify({ repo: 'acme' }));
});
afterEach(() => fs.rmSync(campaignDir, { recursive: true, force: true }));

type Unit = Receipt['units'][number];
const receiptOf = (units: Unit[]): Receipt => {
  const body = { inputs_digest: 'digest', units, actions: [], held: [] };
  return { ...body, receipt_id: receiptId(body), slots: { slots: 4, test_slots: 1, light_only: false }, at: '2026-12-04T00:00:00.000Z' };
};
const ready = { status: 'ready', phase: 'handle' };
const queueOf = (...nums: number[]) => ({ refreshed_at: 'x', issues: Object.fromEntries(nums.map((n) => [String(n), { ...ready }])) });
const pair: Unit = { id: 'acme#11', step: 'implement', members: [12, 11] };
const now = '2026-12-04T10:00:00.000Z';
const grouped = { group_id: 'grp-11', group_lead: 11, group_members: [11, 12] };

describe('planRecordGroup', () => {
  test('writes the group fields on every member, lead = lowest, and a second run writes nothing', () => {
    const plan = planRecordGroup({ queue: queueOf(11, 12), receipt: receiptOf([pair]), campaignDir, now });
    if (!plan.ok) throw new Error(plan.reason);
    expect(plan.written).toBe(true);
    expect(plan.grouped).toEqual([{ lead: 11, members: [11, 12] }]);
    expect(plan.queue.issues['11']).toEqual({ ...ready, ...grouped });
    expect(plan.queue.issues['12']).toEqual({ ...ready, ...grouped });

    const again = planRecordGroup({ queue: plan.queue, receipt: receiptOf([pair]), campaignDir, now });
    expect(again.ok && again.written).toBe(false);
  });

  test('a member missing from the queue is refused naming the issue, and nothing is planned', () => {
    const plan = planRecordGroup({ queue: queueOf(11, 12), receipt: receiptOf([{ ...pair, members: [11, 12, 99] }]), campaignDir, now });
    expect(plan.ok).toBe(false);
    expect(plan.ok ? '' : plan.reason).toContain('#99');
  });

  test('a unit key that is not the lead is refused', () => {
    const plan = planRecordGroup({ queue: queueOf(11, 12), receipt: receiptOf([{ ...pair, id: 'acme#12' }]), campaignDir, now });
    expect(plan.ok).toBe(false);
    expect(plan.ok ? '' : plan.reason).toContain('acme#12');
  });

  test('a singleton unit and a unit without members write no group fields', () => {
    const units: Unit[] = [{ id: 'acme#11', step: 'implement', members: [11] }, { id: 'acme#12', step: 'implement' }];
    const plan = planRecordGroup({ queue: queueOf(11, 12), receipt: receiptOf(units), campaignDir, now });
    expect(plan).toMatchObject({ ok: true, written: false, grouped: [] });
    expect(plan.ok && plan.queue.issues['11']).toEqual(ready);
  });

  test('a unit whose members collapse to a singleton after deduplication writes no 1-member group', () => {
    const dupSingleton: Unit = { id: 'acme#11', step: 'implement', members: [11, 11] };
    const plan = planRecordGroup({ queue: queueOf(11, 12), receipt: receiptOf([dupSingleton]), campaignDir, now });
    expect(plan).toMatchObject({ ok: true, written: false, grouped: [] });
    expect(plan.ok && plan.queue.issues['11']).toEqual(ready);
    expect(plan.ok ? groupError(plan.queue.issues) : 'failed').toBeNull();
  });

  test('a receipt unit naming a demoted member is refused, so a stale receipt cannot regroup it', () => {
    const queue = queueOf(11, 12);
    queue.issues['12'] = { ...ready, group_demoted: true } as typeof queue.issues['12'];
    const plan = planRecordGroup({ queue, receipt: receiptOf([pair]), campaignDir, now });
    expect(plan.ok).toBe(false);
    expect(plan.ok ? '' : plan.reason).toContain('#12');
  });

  test('a stale partial group on a member is overwritten with the planned values', () => {
    const queue = queueOf(11, 12);
    queue.issues['12'] = { ...ready, group_id: 'grp-old' } as typeof queue.issues['12'];
    const plan = planRecordGroup({ queue, receipt: receiptOf([pair]), campaignDir, now });
    expect(plan.ok && plan.written).toBe(true);
    expect(plan.ok && plan.queue.issues['12']).toEqual({ ...ready, ...grouped });
  });
});

describe('planRecordGroup on a unit whose members changed', () => {
  const trio = { group_id: 'grp-11', group_lead: 11, group_members: [11, 12, 13] };
  const recorded = (extra: Record<string, object> = {}) => ({
    refreshed_at: 'x',
    issues: Object.fromEntries(['11', '12', '13'].map((n) => [n, { ...ready, ...trio, ...extra[n] }])) as Record<string, Record<string, unknown>>,
  });
  const record = (queue: ReturnType<typeof recorded>, ...units: Unit[]) => planRecordGroup({ queue, receipt: receiptOf(units), campaignDir, now });
  const groupOf = (e: Record<string, unknown>) => e.group_members;

  test.each([
    ['a member left', [11, 12], 13],
    ['the lead left', [12, 13], 11],
  ])('%s: the rest are one group, it carries none, and the write guard takes the queue', (_, members, gone) => {
    const plan = record(recorded({ [gone]: { status: 'closed', pr: 7 } }), { id: `acme#${members[0]}`, members });
    if (!plan.ok) throw new Error(plan.reason);
    expect(members.map((n) => plan.queue.issues[String(n)])).toEqual(members.map(() => ({ ...ready, group_id: `grp-${members[0]}`, group_lead: members[0], group_members: members })));
    expect(plan.queue.issues[String(gone)]).toEqual({ ...ready, status: 'closed', pr: 7 });
    expect(plan.changed).toEqual([{ lead: members[0], members, was: [11, 12, 13] }]);
    const tmpPath = path.join(campaignDir, 'queue.json.tmp');
    fs.writeFileSync(tmpPath, JSON.stringify(plan.queue));
    expect(validateStateWrite({ tmpPath, livePath: path.join(campaignDir, 'queue.json'), entityKey: 'issues' })).toMatchObject({ ok: true });
  });

  test('the last member left is a singleton again', () => {
    const plan = record(recorded(), { id: 'acme#12' });
    expect(plan.ok && Object.values(plan.queue.issues as object).map(groupOf)).toEqual([undefined, undefined, undefined]);
    expect(plan).toMatchObject({ written: true, grouped: [], changed: [{ lead: 12, members: [12], was: [11, 12, 13] }] });
  });

  test('a group split over two units of one receipt gives the same queue in either order', () => {
    const [two, one]: Unit[] = [{ id: 'acme#11', members: [11, 12] }, { id: 'acme#13' }];
    const plan = record(recorded(), two, one);
    expect(plan.ok && Object.values(plan.queue.issues as object).map(groupOf)).toEqual([[11, 12], [11, 12], undefined]);
    const reversed = record(recorded(), one, two);
    expect(reversed.ok && reversed.queue).toEqual(plan.ok && plan.queue);
  });

  test("another campaign's unit with the same number leaves the group alone", () => {
    expect(record(recorded(), { id: 'other#11' })).toMatchObject({ ok: true, written: false, changed: [] });
  });

  test('a group with a pull request, a dispatch or a member in flight is never dissolved', () => {
    const lead = { '11': { pr: 7 } };
    expect(record(recorded(lead), { id: 'acme#11', step: 'review' })).toMatchObject({ ok: true, written: false, changed: [] });
    expect(record(recorded({ '12': { status: 'in-flight' } }), { id: 'acme#11' })).toMatchObject({ ok: true, written: false, changed: [] });
    expect(record(recorded({ '13': { dispatch: { at: now } } }), { id: 'acme#11', members: [11, 12] })).toMatchObject({ ok: false, reason: expect.stringContaining('#13') });
  });

  test('an unchanged group reports no change', () => {
    expect(record(recorded(), { id: 'acme#11', members: [11, 12, 13] })).toMatchObject({ ok: true, written: false, changed: [] });
  });
});

describe('planDemoteGroup', () => {
  const groupedQueue = () => {
    const queue = queueOf(11, 12, 13);
    for (const n of ['11', '12']) queue.issues[n] = { ...ready, ...grouped } as typeof queue.issues[string];
    return queue;
  };

  test('clears the group fields on every member and leaves other issues alone', () => {
    const plan = planDemoteGroup({ queue: groupedQueue(), lead: 11, now });
    if (!plan.ok) throw new Error(plan.reason);
    expect(plan).toMatchObject({ written: true, demoted: { lead: 11, members: [11, 12] } });
    expect(plan.queue.issues['11']).toEqual({ ...ready, group_demoted: true });
    expect(plan.queue.issues['12']).toEqual({ ...ready, group_demoted: true });
    expect(plan.queue.issues['13']).toEqual(ready);
    expect(plan.queue.refreshed_at).toBe(now);
  });

  test('an issue that is already a singleton writes nothing', () => {
    const queue = queueOf(11, 12);
    const plan = planDemoteGroup({ queue, lead: 11, now });
    expect(plan).toMatchObject({ ok: true, written: false, demoted: { lead: 11, members: [] } });
    expect(plan.ok && plan.queue).toEqual(queue);
  });

  test('a lead absent from the queue is refused naming the issue', () => {
    const plan = planDemoteGroup({ queue: groupedQueue(), lead: 99, now });
    expect(plan.ok).toBe(false);
    expect(plan.ok ? '' : plan.reason).toContain('#99');
  });

  test('a member that is not the lead is refused naming the lead', () => {
    const plan = planDemoteGroup({ queue: groupedQueue(), lead: 12, now });
    expect(plan.ok).toBe(false);
    expect(plan.ok ? '' : plan.reason).toContain('#11');
  });

  test('a group member missing from the queue is refused naming the member', () => {
    const queue = groupedQueue();
    queue.issues['11'] = { ...ready, ...grouped, group_members: [11, 12, 98] } as typeof queue.issues[string];
    const plan = planDemoteGroup({ queue, lead: 11, now });
    expect(plan.ok).toBe(false);
    expect(plan.ok ? '' : plan.reason).toContain('#98');
  });

  test('a lead with partial group fields is refused naming the missing field', () => {
    const queue = groupedQueue();
    queue.issues['11'] = { ...ready, group_id: 'grp-11' } as typeof queue.issues[string];
    const plan = planDemoteGroup({ queue, lead: 11, now });
    expect(plan.ok).toBe(false);
    expect(plan.ok ? '' : plan.reason).toContain('group_lead');
  });

  test('a lead whose group_members is not an array of issue numbers is refused', () => {
    const queue = groupedQueue();
    queue.issues['11'] = { ...ready, ...grouped, group_members: '11,12' } as unknown as typeof queue.issues[string];
    const plan = planDemoteGroup({ queue, lead: 11, now });
    expect(plan.ok).toBe(false);
    expect(plan.ok ? '' : plan.reason).toContain('group_members');
  });

  test('a lead missing from its own group_members is still cleared with the rest', () => {
    const queue = groupedQueue();
    for (const n of ['11', '12']) queue.issues[n] = { ...ready, ...grouped, group_members: [12] } as typeof queue.issues[string];
    const plan = planDemoteGroup({ queue, lead: 11, now });
    expect(plan.ok && plan.demoted.members).toEqual([11, 12]);
    expect(plan.ok && plan.queue.issues['11']).toEqual({ ...ready, group_demoted: true });
  });

  test('a member that carries another group is refused naming it', () => {
    const queue = groupedQueue();
    queue.issues['12'] = { ...ready, group_id: 'grp-7', group_lead: 7, group_members: [7, 12] } as typeof queue.issues[string];
    const plan = planDemoteGroup({ queue, lead: 11, now });
    expect(plan.ok).toBe(false);
    expect(plan.ok ? '' : plan.reason).toContain('#12');
  });
});

describe('planSplitMember', () => {
  const working = { status: 'in-flight', phase: 'review', pr: 90, notes: 'ci-red', review_iteration: 2, last_review: { status: 'changes_requested' }, group_id: 'grp-11', group_lead: 11 };
  const groupOf = (...members: number[]) => ({ refreshed_at: 'x', issues: Object.fromEntries(members.map((n) => [String(n), { ...working, title: `Issue ${n}`, group_members: members }])) as Record<string, Record<string, unknown>> });
  const split = (queue: ReturnType<typeof groupOf>, member: number) => planSplitMember({ queue, member, now });

  test('sends the member back to ready with nothing of the shared pull request, and the others keep their group', () => {
    const plan = split(groupOf(11, 12, 13), 12);
    if (!plan.ok) throw new Error(plan.reason);
    expect(plan.split).toEqual({ issue: 12, lead: 11, members: [11, 13] });
    expect(plan.queue.issues['12']).toEqual({ title: 'Issue 12', status: 'ready', phase: 'plan', pr: null, worktree: null, notes: null, group_demoted: true });
    for (const n of [11, 13]) expect(plan.queue.issues[String(n)]).toEqual({ ...working, title: `Issue ${n}`, group_members: [11, 13] });
    expect(groupError(plan.queue.issues)).toBeNull();
  });

  test('a split that leaves one issue makes it a singleton that keeps its pull request', () => {
    const plan = split(groupOf(11, 12), 12);
    if (!plan.ok) throw new Error(plan.reason);
    const { group_id: _id, group_lead: _lead, ...alone } = working;
    expect(plan.queue.issues['11']).toEqual({ ...alone, title: 'Issue 11' });
  });

  test('a blocked member stays blocked with its note', () => {
    const queue = groupOf(11, 12);
    Object.assign(queue.issues['12'], { status: 'blocked', notes: 'needs-owner: which format?' });
    const plan = split(queue, 12);
    if (!plan.ok) throw new Error(plan.reason);
    expect(plan.queue.issues['12']).toEqual({ title: 'Issue 12', status: 'blocked', phase: 'plan', pr: null, worktree: null, notes: 'needs-owner: which format?', group_demoted: true });
  });

  const ciLimit = 'awaiting-user: CI fix rounds exhausted at 3/3 on PR #90';

  test.each<[string, string | null, string, string | null]>([
    ['alone', null, 'ready', null],
    ['beside its own question', 'awaiting-user: scope', 'blocked', 'awaiting-user: scope'],
  ])('exhausted CI fix rounds noted on the member %s stay with the pull request, on the lead', (_name, own, status, notes) => {
    const queue = groupOf(11, 12, 13);
    Object.assign(queue.issues['12']!, { status: 'blocked', last_ci_fix: { pr: 90, head_sha: 'a', at: 't' }, notes: [ciLimit, own].filter(Boolean).join('; ') });
    const plan = split(queue, 12);
    if (!plan.ok) throw new Error(plan.reason);
    expect(plan.queue.issues['12']).toEqual({ title: 'Issue 12', status, notes, phase: 'plan', pr: null, worktree: null, group_demoted: true });
    expect(plan.queue.issues['11']).toMatchObject({ status: 'blocked', notes: ciLimit, pr: 90 });
    expect(plan.queue.issues['13']).toMatchObject({ status: 'in-flight', notes: 'ci-red' });
    queue.issues['11'] = { ...queue.issues['11'], status: 'blocked', notes: 'merge-order cycle with #6' };
    const held = split(queue, 12);
    expect(held.ok && held.queue.issues['11']).toMatchObject({ status: 'blocked', notes: `${ciLimit}; merge-order cycle with #6` });
  });

  test.each<[string, Record<string, unknown>, string]>([
    ['an owner question on a lead that is not blocked', { status: 'in-flight', notes: 'awaiting-user: scope' }, '; awaiting-user: scope'],
    ['a trunk wait', { status: 'in-flight', notes: 'waiting-on-trunk-fix #6' }, '; waiting-on-trunk-fix #6'],
    ['a merge conflict the owner has to decide', { status: 'blocked', notes: 'merge-conflict-semantic:a.ts' }, '; merge-conflict-semantic:a.ts'],
    ['a drain token', { status: 'blocked', notes: 'ci-red' }, ''],
  ])('the limit that moves to the lead keeps what somebody still has to answer there: %s', (_name, own, beside) => {
    const queue = groupOf(11, 12);
    Object.assign(queue.issues['12']!, { status: 'blocked', notes: ciLimit });
    Object.assign(queue.issues['11']!, own);
    const plan = split(queue, 12);
    expect(plan.ok && plan.queue.issues['11']).toMatchObject({ status: 'blocked', notes: `${ciLimit}${beside}` });
  });

  test('a member that waits for acceptance still waits after the split, and the limit under its wait goes to the lead', () => {
    const queue = groupOf(11, 12);
    queue.issues['12'] = { ...asHeld({ ...queue.issues['12'], status: 'blocked', notes: ciLimit } as QueueIssue, TEXT_CHANGED) };
    const plan = split(queue, 12);
    if (!plan.ok) throw new Error(plan.reason);
    expect(plan.queue.issues['12']).toEqual({ title: 'Issue 12', status: 'blocked', notes: TEXT_CHANGED, awaiting_acceptance: true, phase: 'plan', pr: null, worktree: null, group_demoted: true });
    expect(plan.queue.issues['11']).toMatchObject({ status: 'blocked', notes: ciLimit });
  });

  test('a lead that waits for acceptance takes the limit under its wait', () => {
    const queue = groupOf(11, 12);
    Object.assign(queue.issues['12']!, { status: 'blocked', notes: ciLimit });
    queue.issues['11'] = { ...asHeld({ ...queue.issues['11'], notes: null } as QueueIssue, TEXT_CHANGED) };
    const plan = split(queue, 12);
    expect(plan.ok && plan.queue.issues['11']).toMatchObject({ status: 'blocked', notes: TEXT_CHANGED, awaiting_acceptance: true, held_from: { status: 'blocked', notes: ciLimit } });
  });

  test('a lead that is finished is left alone: another open issue of the pull request takes the limit', () => {
    const queue = groupOf(11, 12, 13);
    Object.assign(queue.issues['12']!, { status: 'blocked', notes: ciLimit });
    Object.assign(queue.issues['11']!, { status: 'closed', phase: 'done', notes: null });
    const plan = split(queue, 12);
    if (!plan.ok) throw new Error(plan.reason);
    expect(plan.queue.issues['11']).toMatchObject({ status: 'closed', phase: 'done', notes: null });
    expect(plan.queue.issues['13']).toMatchObject({ status: 'blocked', notes: ciLimit });
  });

  test('an issue in no group writes nothing', () => {
    expect(split({ refreshed_at: 'x', issues: { '12': { status: 'ready' } } }, 12)).toMatchObject({ ok: true, written: false });
  });

  test.each<[string, (q: ReturnType<typeof groupOf>) => void, number, string]>([
    ['the lead', () => {}, 11, 'leads its group'],
    ['an issue that is not in the queue', () => {}, 99, '#99'],
    ['a member that is done', (q) => { q.issues['12'].status = 'merged'; }, 12, 'already merged'],
    ['a member while a worker runs on the group', (q) => { q.issues['11'].dispatch = { role: 'implementer' }; }, 12, 'worker is running on #11'],
    ['a member of a group its entries do not agree on', (q) => { q.issues['13'].group_lead = 7; }, 12, '#13'],
  ])('refuses %s', (_name, change, member, reason) => {
    const queue = groupOf(11, 12, 13);
    change(queue);
    const plan = split(queue, member);
    expect(plan.ok ? '' : plan.reason).toContain(reason);
  });
});
