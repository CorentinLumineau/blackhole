import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from './fs.ts';
import { planDemoteGroup, planRecordGroup } from './record-group.ts';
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
