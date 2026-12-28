import { describe, expect, test } from 'bun:test';
import { planEpicMilestones, type EpicChild } from './epic-milestones.ts';

const twoGoals: EpicChild[] = [
  { number: 11, goal: 'A' },
  { number: 12, goal: 'A' },
  { number: 13, goal: 'B' },
  { number: 14, goal: 'B' },
];

describe('planEpicMilestones in milestone mode', () => {
  test('groups children sharing a goal into one independent milestone each', () => {
    const plans = planEpicMilestones(10, twoGoals, 'milestone');
    expect(plans).toEqual([
      { milestone_plan_id: '10-m1', lead: 11, children: [11, 12], stack_on: null, depends_on: [] },
      { milestone_plan_id: '10-m2', lead: 13, children: [13, 14], stack_on: null, depends_on: [] },
    ]);
  });

  test('a cross-goal child dependency stacks the dependent milestone on the other', () => {
    const children = twoGoals.map((c) => (c.number === 13 ? { ...c, depends_on: [12] } : c));
    const plans = planEpicMilestones(10, children, 'milestone');
    expect(plans.map((p) => [p.milestone_plan_id, p.stack_on, p.depends_on])).toEqual([
      ['10-m1', null, []],
      ['10-m2', '10-m1', ['10-m1']],
    ]);
  });

  test('a dependency inside one goal does not layer and the lead is first in topological order', () => {
    const children: EpicChild[] = [
      { number: 11, goal: 'A', depends_on: [12] },
      { number: 12, goal: 'A' },
    ];
    const [only, ...rest] = planEpicMilestones(10, children, 'milestone');
    expect(rest).toEqual([]);
    expect(only).toEqual({ milestone_plan_id: '10-m1', lead: 12, children: [12, 11], stack_on: null, depends_on: [] });
  });

  test('a dependency outside the epic is ignored', () => {
    const plans = planEpicMilestones(10, [{ number: 11, goal: 'A', depends_on: [999] }], 'milestone');
    expect(plans[0]?.stack_on).toBeNull();
  });

  test('stacks on the latest of several upstream milestones', () => {
    const children: EpicChild[] = [
      { number: 11, goal: 'A' },
      { number: 12, goal: 'B' },
      { number: 13, goal: 'C', depends_on: [11, 12] },
    ];
    const plans = planEpicMilestones(10, children, 'milestone');
    expect(plans[2]).toMatchObject({ milestone_plan_id: '10-m3', stack_on: '10-m2', depends_on: ['10-m1', '10-m2'] });
  });

  test('orders milestones topologically and stacks on the latest upstream milestone when an earlier-seen goal depends on a later-seen goal', () => {
    const children: EpicChild[] = [
      { number: 1, goal: 'A' },
      { number: 2, goal: 'B' },
      { number: 3, goal: 'A', depends_on: [2] },
      { number: 4, goal: 'C', depends_on: [3, 2] },
    ];
    const plans = planEpicMilestones(10, children, 'milestone');
    expect(plans).toEqual([
      { milestone_plan_id: '10-m1', lead: 2, children: [2], stack_on: null, depends_on: [] },
      { milestone_plan_id: '10-m2', lead: 1, children: [1, 3], stack_on: '10-m1', depends_on: ['10-m1'] },
      { milestone_plan_id: '10-m3', lead: 4, children: [4], stack_on: '10-m2', depends_on: ['10-m1', '10-m2'] },
    ]);
  });

  test('a cycle between milestones is an error naming the milestone ids', () => {
    const children: EpicChild[] = [
      { number: 11, goal: 'A', depends_on: [14] },
      { number: 12, goal: 'A' },
      { number: 13, goal: 'B', depends_on: [12] },
      { number: 14, goal: 'B' },
    ];
    expect(() => planEpicMilestones(10, children, 'milestone')).toThrow(/10-m1.*10-m2|10-m2.*10-m1/);
  });

  test('a cycle between children is an error naming the children', () => {
    const children: EpicChild[] = [
      { number: 11, goal: 'A', depends_on: [12] },
      { number: 12, goal: 'A', depends_on: [11] },
    ];
    expect(() => planEpicMilestones(10, children, 'milestone')).toThrow(/#11.*#12/);
  });

  test('a child with no goal is an error', () => {
    expect(() => planEpicMilestones(10, [{ number: 11, goal: '  ' }], 'milestone')).toThrow(/#11.*goal/);
  });
});

describe('planEpicMilestones in issue mode', () => {
  test('returns one plan per child with no milestone id and no stacking', () => {
    const plans = planEpicMilestones(10, twoGoals, 'issue');
    expect(plans).toHaveLength(4);
    expect(plans.map((p) => p.children)).toEqual([[11], [12], [13], [14]]);
    for (const plan of plans) {
      expect(plan.milestone_plan_id).toBeNull();
      expect(plan.stack_on).toBeNull();
      expect(plan.lead).toBe(plan.children[0]!);
    }
  });
});
