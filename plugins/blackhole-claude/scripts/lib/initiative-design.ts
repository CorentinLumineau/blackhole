import { DONE_STATUSES } from './campaign-status/queue.ts';
import type { Initiative, InitiativeMilestone, QueueIssue, QueueJson } from './campaign-status/types.ts';
import { checkGroupPlan } from './group-plan.ts';
import { LANE_LABEL_PREFIX } from './lane.ts';
import { drainStep, readyHold } from './pareto-order.ts';
import type { PrSizing } from './pr-sizing.ts';
import { domainsOf, unitLoc } from './unit-size.ts';
import { isEndedDrain, proposeGroups } from './wave-group.ts';

// Initiative design step (ADR-085 § Design step): the `ready` issues that carry no initiative, clustered
// into topic milestones, ordered by stored Pareto priority with dependencies first, each multi-issue
// milestone checked against the group budgets. Pure: no I/O, no clock, the input is never mutated.

type Issues = Record<string, QueueIssue>;

export type ExcludeReason = 'started-milestone' | 'has-initiative' | 'has-pr' | 'claimed' | 'held' | 'unmet-dependency';
export type Exclusion = { issue: number; reason: ExcludeReason };
export type MilestoneBudget = { ok: boolean; findings: string[] };
export type DesignedMilestone = InitiativeMilestone & {
  topic: string | null;
  priority: number;
  effort: number;
  unscored: number[];
  budget: MilestoneBudget;
};
export type InitiativeProposal = { candidates: number[]; milestones: DesignedMilestone[]; excluded: Exclusion[]; cycles: string[] };

const isDone = (i: QueueIssue | undefined): boolean => DONE_STATUSES.includes(i?.status ?? '');
const byNumber = (a: number, b: number): number => a - b;

/** A milestone that left `pending`, one a queue entry already points at, or a drain one, which no design proposes: a re-run never changes it. */
export const isStarted = (m: InitiativeMilestone, issues: Issues): boolean =>
  m.status !== 'pending' || m.drain !== undefined || m.issues.some((n) => issues[String(n)]?.milestone_id === m.id);

/** The issues `m` still reserves: none once it is an ended drain. */
export const reservedIssues = (m: InitiativeMilestone): number[] => (isEndedDrain(m) ? [] : m.issues.filter((n) => !(m.dropped ?? []).some((d) => d.issue === n)));

/** The issues with the claim of an ended drain milestone cleared, so the next design can take what it left unfinished. */
export function withoutEndedDrainClaims(queue: QueueJson): Issues {
  const isOver = ({ initiative, milestone_id }: QueueIssue): boolean => queue.initiatives?.[initiative ?? '']?.milestones.some((m) => m.id === milestone_id && isEndedDrain(m)) ?? false;
  const free = ({ initiative: _initiative, milestone_id: _milestone, ...entry }: QueueIssue): QueueIssue => entry;
  return Object.fromEntries(Object.entries(queue.issues ?? {}).map(([n, entry]) => [n, isOver(entry) ? free(entry) : entry]));
}

function exclusionOf(issue: QueueIssue, holdLabels: readonly string[]): ExcludeReason | null {
  if (issue.initiative !== undefined || issue.milestone_id !== undefined) return 'has-initiative';
  if (typeof issue.pr === 'number') return 'has-pr';
  if (issue.dispatch || issue.park_kind || (issue.labels ?? []).some((l) => l.startsWith(LANE_LABEL_PREFIX))) return 'claimed';
  // The design also leaves out a parked issue (`readyHold`'s default label).
  if (drainStep(issue) !== null || readyHold(issue) !== null || readyHold(issue, holdLabels) !== null) return 'held';
  return null;
}

/** The `ready` entries free to cluster, and each other `ready` entry with its reason; an unmet dependency repeats until stable. */
export function candidatesOf(issues: Issues, kept: ReadonlySet<number> = new Set(), holdLabels: readonly string[] = []): { candidates: number[]; excluded: Exclusion[] } {
  const excluded: Exclusion[] = [];
  const open = new Set<number>();
  for (const [key, issue] of Object.entries(issues)) {
    if (issue.status !== 'ready') continue;
    const reason = kept.has(Number(key)) && issue.initiative === undefined ? 'started-milestone' : exclusionOf(issue, holdLabels);
    if (reason) excluded.push({ issue: Number(key), reason });
    else open.add(Number(key));
  }
  for (let changed = true; changed; ) {
    changed = false;
    for (const n of [...open]) {
      if ((issues[String(n)].depends_on ?? []).some((d) => !open.has(d) && !isDone(issues[String(d)]))) {
        open.delete(n);
        excluded.push({ issue: n, reason: 'unmet-dependency' });
        changed = true;
      }
    }
  }
  return { candidates: [...open].sort(byNumber), excluded: excluded.sort((a, b) => a.issue - b.issue) };
}

/** Epic parent, else epic milestone plan, else the `app:*` labels with the `kind/*` labels; null when none applies (a `kind/*` label alone is no topic). */
export function topicOf(issue: QueueIssue): string | null {
  if (typeof issue.epic_parent === 'number') return `epic:${issue.epic_parent}`;
  if (issue.milestone_plan_id) return `plan:${issue.milestone_plan_id}`;
  const labels = issue.labels ?? [];
  const apps = labels.filter((l) => l.startsWith('app:')).sort();
  const kinds = labels.filter((l) => l.startsWith('kind/')).sort();
  return apps.length ? [...apps, ...kinds].join('|') : null;
}

/** The group budgets over one milestone, measured by `checkGroupPlan` on a synthetic plan; only `over-budget` findings count (no tests exist at design time). A lone issue is skipped. */
export function milestoneBudget(members: number[], issues: Issues, sizing: PrSizing): MilestoneBudget {
  if (members.length < 2) return { ok: true, findings: [] };
  const entry = (n: number): QueueIssue => issues[String(n)];
  const paths = [...new Set(members.flatMap((n) => entry(n).touch_paths ?? []))];
  const blocks = members.map((n) => {
    const criteria = Array.from({ length: entry(n).ac_count ?? 0 }, (_, k) => `- #${n}.${k + 1}: criterion - test: \`design.test.ts\``);
    return [`### #${n}`, ...criteria].join('\n');
  });
  const loc = unitLoc(members.map((issue) => ({ issue, size: entry(issue).size })), sizing).loc;
  const planText = ['## Issues', ...blocks, '## Group Size', `- loc: ${loc}`, `- files: ${paths.length}`, `- domains: ${domainsOf(paths).size}`, ''].join('\n');
  const findings = checkGroupPlan({ planText, members, sizing }).filter((f) => f.code === 'over-budget').map((f) => f.message);
  return { ok: findings.length === 0, findings };
}

// Pass 1 packs one topic by the budgets alone (thresholds 0), so affinity only picks among groups that fit.
const relaxed = (sizing: PrSizing): PrSizing => ({ ...sizing, join_threshold: 0, mean_threshold: 0 });

function cluster(issues: Issues, candidates: number[], sizing: PrSizing, defaultTouchPaths: readonly string[]): Array<{ members: number[]; topic: string | null }> {
  const byTopic = new Map<string, number[]>();
  for (const n of candidates) {
    const topic = topicOf(issues[String(n)]);
    if (topic !== null) byTopic.set(topic, [...(byTopic.get(topic) ?? []), n]);
  }
  const out: Array<{ members: number[]; topic: string | null }> = [];
  const left: number[] = candidates.filter((n) => topicOf(issues[String(n)]) === null);
  for (const [topic, members] of byTopic) {
    for (const g of proposeGroups(issues, relaxed(sizing), members, { anySize: true, defaultTouchPaths })) {
      out.push({ members: g.members, topic });
    }
  }
  for (const g of proposeGroups(issues, sizing, left, { defaultTouchPaths })) {
    out.push({ members: g.members, topic: null });
  }
  return out;
}

/** Cluster, check and order the initiative-less `ready` issues; see ADR-085 § Design step for the rules. `existing` is the target initiative's milestones: a started one keeps its issues and its id, and new ids continue after the highest started one, since a pending one is re-designed and its id reused. Every proposed milestone also depends on `drains`, the open drain milestones of the target initiative. */
export function designInitiative(issues: Issues, sizing: PrSizing, existing: InitiativeMilestone[] = [], drains: string[] = [], defaultTouchPaths: readonly string[] = [], holdLabels: readonly string[] = []): InitiativeProposal {
  const started = existing.filter((m) => isStarted(m, issues));
  const kept = new Set(started.flatMap(reservedIssues));
  const { candidates, excluded } = candidatesOf(issues, kept, holdLabels);
  const groups = cluster(issues, candidates, sizing, defaultTouchPaths).map((g) => ({ ...g, members: [...g.members].sort(byNumber) }));
  const scored = groups.map((g) => {
    const stored = g.members.map((n) => issues[String(n)].pareto);
    return {
      ...g,
      priority: stored.reduce((s, p) => s + (p?.priority ?? 0), 0),
      effort: stored.reduce((s, p) => s + (p?.effort ?? 0), 0),
      unscored: g.members.filter((n) => !issues[String(n)].pareto),
    };
  });
  const owner = new Map(scored.flatMap((g, i) => g.members.map((n) => [n, i] as const)));
  const needs = scored.map((g, i) => new Set(g.members.flatMap((n) => (issues[String(n)].depends_on ?? []).map((d) => owner.get(d)).filter((o): o is number => o !== undefined && o !== i))));

  const order: number[] = [];
  const stuck = new Set<number>();
  const best = (pool: number[]): number =>
    pool.sort((a, b) => scored[b].priority - scored[a].priority || scored[a].effort - scored[b].effort || scored[a].members[0] - scored[b].members[0])[0];
  for (let rest = scored.map((_, i) => i); rest.length; ) {
    const ready = rest.filter((i) => [...needs[i]].every((d) => order.includes(d)));
    if (!ready.length) rest.forEach((i) => stuck.add(i));
    const next = best(ready.length ? ready : [...rest]);
    order.push(next);
    rest = rest.filter((i) => i !== next);
  }
  const first = Math.max(0, ...started.map((m) => Number(/^M(\d+)$/.exec(m.id)?.[1] ?? 0)));
  const id = (i: number): string => `M${first + order.indexOf(i) + 1}`;
  const milestones = order.map((i): DesignedMilestone => {
    const g = scored[i];
    return {
      id: id(i),
      issues: g.members,
      touch_paths: [...new Set(g.members.flatMap((n) => issues[String(n)].touch_paths ?? []))].sort(),
      depends_on: [...drains, ...[...needs[i]].map(id).sort()],
      pr: null,
      status: 'pending',
      topic: g.topic,
      priority: g.priority,
      effort: g.effort,
      unscored: g.unscored,
      budget: milestoneBudget(g.members, issues, sizing),
    };
  });
  return { candidates, milestones, excluded, cycles: [...stuck].map(id).sort() };
}

/** The queue with `initiatives.<id>` installed from a proposal (ADR-085 § Design step): started milestones of an existing initiative stay verbatim, every proposed milestone lands `pending` without its design-only fields. `drains` are new drain milestones, installed ahead of the proposed ones; with nothing proposed the pending milestones stay and wait on them too. The input is not mutated and nothing is claimed; the only `issues` entries touched are proposed ones an ended drain still claims, which lose that claim. */
export function applyInitiative(queue: QueueJson, id: string, topic: string, proposal: InitiativeProposal, settings: Pick<Initiative, 'brief' | 'stop_rules' | 'perpetual'> = {}, drains: InitiativeMilestone[] = []): QueueJson {
  const current = queue.initiatives?.[id];
  const issues = queue.issues ?? {};
  const kept = [...(current?.milestones ?? []), ...drains].filter((m) => isStarted(m, issues));
  const fresh = proposal.milestones.map((m): InitiativeMilestone => ({ id: m.id, issues: m.issues, touch_paths: m.touch_paths, depends_on: m.depends_on, pr: null, status: 'pending' }));
  const pending = fresh.length ? [] : (current?.milestones ?? []).filter((m) => !isStarted(m, issues)).map((m) => ({ ...structuredClone(m), depends_on: [...drains.map((d) => d.id), ...(m.depends_on ?? [])] }));
  // A started milestone may name a parent that was over without ever starting; that parent leaves with the old plan, and a new
  // milestone under its id is not the parent.
  const ids = new Set([...kept, ...pending].map((m) => m.id));
  const started = structuredClone(kept).map((m) => (m.depends_on ? { ...m, depends_on: m.depends_on.filter((d) => ids.has(d)) } : m));
  const next = structuredClone(queue);
  const freed = withoutEndedDrainClaims(next);
  for (const n of fresh.flatMap((m) => m.issues)) if (next.issues?.[String(n)]) next.issues[String(n)] = freed[String(n)];
  next.initiatives = { ...next.initiatives, [id]: { ...current, topic: current?.topic ?? topic, status: 'active', ...settings, milestones: [...started, ...pending, ...fresh] } };
  return next;
}
