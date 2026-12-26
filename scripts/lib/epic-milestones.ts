import type { PrSizingMode } from './pr-sizing.ts';

// Epic to milestone plans (epic-orchestration.md § 7): children sharing a goal are one milestone, one
// plan, one PR. Pure: callers resolve the mode through `resolveEffectiveMode` and own every queue write.

/** One child issue of an epic: its number, the goal it shares with sibling children, and its in-epic dependencies. */
export type EpicChild = { number: number; goal: string; depends_on?: number[] };

export type MilestonePlan = {
  /** `<epic>-m<k>` in milestone mode; null in issue mode, where each child keeps its own plan. */
  milestone_plan_id: string | null;
  /** First member in topological order; its branch and `plans/issue-<lead>.md` carry the milestone. */
  lead: number;
  children: number[];
  /** The upstream milestone this one's PR stacks on (V-STACK-02); the latest when several are upstream. */
  stack_on: string | null;
  depends_on: string[];
};

const tag = (numbers: number[]): string => numbers.map((n) => `#${n}`).join(', ');

/** Kahn's algorithm, ties broken by the lowest number; `stuck` lists the nodes a cycle leaves behind. */
const topoOrder = (nodes: number[], edges: Map<number, Set<number>>): { order: number[]; stuck: number[] } => {
  const remaining = new Map(nodes.map((n) => [n, new Set(edges.get(n) ?? [])]));
  const order: number[] = [];
  while (remaining.size > 0) {
    const ready = [...remaining].filter(([, deps]) => deps.size === 0).map(([n]) => n);
    if (ready.length === 0) return { order, stuck: [...remaining.keys()].sort((a, b) => a - b) };
    const next = Math.min(...ready);
    remaining.delete(next);
    order.push(next);
    for (const deps of remaining.values()) deps.delete(next);
  }
  return { order, stuck: [] };
};

/**
 * Plans an epic's children as milestones.
 *
 * @param epic - the epic's issue number, used in error messages and milestone ids (`<epic>-m<k>`).
 * @param children - the epic's children; `depends_on` entries naming non-members or self are ignored.
 * @param mode - `issue` yields one plan per child (null `milestone_plan_id`, no `stack_on`); `milestone`
 *   groups children by goal into one plan each, and `stack_on` is the latest upstream milestone.
 * @throws on duplicate child numbers, a child dependency cycle, an empty goal (milestone mode),
 *   or a dependency cycle between milestones.
 */
export function planEpicMilestones(epic: number, children: EpicChild[], mode: PrSizingMode): MilestonePlan[] {
  const numbers = children.map((c) => c.number);
  if (new Set(numbers).size !== numbers.length) throw new Error(`epic #${epic}: duplicate child numbers`);
  const byNumber = new Map(children.map((c) => [c.number, c]));
  const childEdges = new Map(children.map((c) => [c.number, new Set((c.depends_on ?? []).filter((d) => byNumber.has(d) && d !== c.number))]));
  const { order, stuck } = topoOrder(numbers, childEdges);
  if (stuck.length > 0) throw new Error(`epic #${epic}: dependency cycle between children ${tag(stuck)}`);

  if (mode === 'issue') {
    return order.map((n) => ({ milestone_plan_id: null, lead: n, children: [n], stack_on: null, depends_on: [] }));
  }

  for (const child of children) {
    if (child.goal.trim() === '') throw new Error(`epic #${epic}: child #${child.number} has no goal`);
  }
  const goalIndex = new Map<string, number>();
  const members: number[][] = [];
  for (const n of order) {
    const goal = byNumber.get(n)!.goal.trim();
    if (!goalIndex.has(goal)) goalIndex.set(goal, members.push([]) - 1);
    members[goalIndex.get(goal)!]!.push(n);
  }
  const ids = members.map((_, i) => `${epic}-m${i + 1}`);
  const milestoneOf = new Map<number, number>();
  members.forEach((group, i) => group.forEach((n) => milestoneOf.set(n, i)));

  const upstream = members.map(() => new Set<number>());
  for (const [child, deps] of childEdges) {
    for (const dep of deps) {
      const from = milestoneOf.get(child)!;
      const to = milestoneOf.get(dep)!;
      if (from !== to) upstream[from]!.add(to);
    }
  }
  const { order: milestoneOrder, stuck: cycle } = topoOrder(
    members.map((_, i) => i),
    new Map(upstream.map((deps, i) => [i, deps])),
  );
  if (cycle.length > 0) throw new Error(`epic #${epic}: dependency cycle between milestones ${cycle.map((i) => ids[i]).join(', ')}`);

  const rankOf = new Map(milestoneOrder.map((origIdx, rank) => [origIdx, rank]));
  const orderedIds = milestoneOrder.map((_, rank) => `${epic}-m${rank + 1}`);

  return milestoneOrder.map((origIdx, rank) => {
    const group = members[origIdx]!;
    const deps = [...upstream[origIdx]!].map((d) => rankOf.get(d)!).sort((a, b) => a - b);
    return {
      milestone_plan_id: orderedIds[rank]!,
      lead: group[0]!,
      children: group,
      stack_on: deps.length > 0 ? orderedIds[deps[deps.length - 1]!]! : null,
      depends_on: deps.map((d) => orderedIds[d]!),
    };
  });
}
