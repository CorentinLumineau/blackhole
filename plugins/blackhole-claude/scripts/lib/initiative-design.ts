import { DONE_STATUSES, isSameRepoKey } from './campaign-status/queue.ts';
import type { Initiative, InitiativeMilestone, QueueIssue, QueueJson } from './campaign-status/types.ts';
import { checkGroupPlan } from './group-plan.ts';
import { LANE_LABEL_PREFIX } from './lane.ts';
import { drainStep, readyHold } from './pareto-order.ts';
import type { PrSizing } from './pr-sizing.ts';
import { domainsOf, unitLoc } from './unit-size.ts';
import { openDrainIds } from './pr-drain.ts';
import { droppedSets, finishedAs, groupBySurface, isEndedDrain, isMilestoneOpen, isMilestoneOver, movedAway, selfWaitTest, type FixedGroup, type Unit } from './wave-group.ts';

// Initiative design step (ADR-085 § Design step): the `ready` issues that carry no initiative, clustered
// into topic milestones, ordered by stored Pareto priority with dependencies first, each multi-issue
// milestone checked against the group budgets. Pure: no I/O, no clock, the input is never mutated.

type Issues = Record<string, QueueIssue>;

export type ExcludeReason = 'started-milestone' | 'pending-milestone' | 'has-initiative' | 'has-pr' | 'claimed' | 'held' | 'unmet-dependency' | 'would-cycle';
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
/** A pending milestone that takes issues, as it will be: `added` are the new ones among `issues`. */
export type Extension = { id: string; added: number[]; issues: number[]; touch_paths: string[]; depends_on: string[]; budget: MilestoneBudget };
/** `milestones` holds the new ones only. */
export type ExtensionProposal = InitiativeProposal & { extended: Extension[] };

const isDone = (i: QueueIssue | undefined): boolean => DONE_STATUSES.includes(i?.status ?? '');
const byNumber = (a: number, b: number): number => a - b;

/** A milestone that left `pending`, one a queue entry already points at, or a drain one, which no design proposes: a re-run never changes it. */
export const isStarted = (m: InitiativeMilestone, issues: Issues, id?: string): boolean =>
  m.status !== 'pending' ||
  m.drain !== undefined ||
  m.issues.some((n) => {
    const entry = issues[String(n)];
    return entry?.milestone_id === m.id && (id === undefined || entry.initiative === undefined || entry.initiative === id);
  });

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

/** The `ready` entries free to cluster, and each other `ready` entry with its reason; an unmet dependency repeats until stable. `listed` are the members of pending milestones an extension keeps: no candidates, but a dependency on one can be met. `cyclic` are issues no new milestone can take. */
export function candidatesOf(issues: Issues, kept: ReadonlySet<number> = new Set(), holdLabels: readonly string[] = [], listed: ReadonlySet<number> = new Set(), cyclic: ReadonlySet<number> = new Set()): { candidates: number[]; excluded: Exclusion[] } {
  const excluded: Exclusion[] = [];
  const open = new Set<number>();
  for (const [key, issue] of Object.entries(issues)) {
    if (!isSameRepoKey(key) || issue.status !== 'ready') continue;
    const reserved = issue.initiative !== undefined ? null : kept.has(Number(key)) ? 'started-milestone' : listed.has(Number(key)) ? 'pending-milestone' : null;
    const reason = reserved ?? exclusionOf(issue, holdLabels) ?? (cyclic.has(Number(key)) ? 'would-cycle' : null);
    if (reason) excluded.push({ issue: Number(key), reason });
    else open.add(Number(key));
  }
  for (let changed = true; changed; ) {
    changed = false;
    for (const n of [...open]) {
      if ((issues[String(n)].depends_on ?? []).some((d) => !open.has(d) && !listed.has(d) && !isDone(issues[String(d)]))) {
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

const highestId = (milestones: InitiativeMilestone[]): number => Math.max(0, ...milestones.map((m) => Number(/^M(\d+)$/.exec(m.id)?.[1] ?? 0)));

const pathsOf = (members: number[], issues: Issues): string[] => members.flatMap((n) => issues[String(n)].touch_paths ?? []);

/** `m` with the fields only a design has, read from its issues. */
function designed(m: InitiativeMilestone, issues: Issues, sizing: PrSizing): DesignedMilestone {
  return { ...m, ...scoreOf(m.issues, issues), budget: milestoneBudget(m.issues, issues, sizing) };
}

function scoreOf(members: number[], issues: Issues) {
  const stored = members.map((n) => issues[String(n)].pareto);
  return {
    topic: topicOf(issues[String(members[0])]),
    priority: stored.reduce((s, p) => s + (p?.priority ?? 0), 0),
    effort: stored.reduce((s, p) => s + (p?.effort ?? 0), 0),
    unscored: members.filter((n) => !issues[String(n)].pareto),
  };
}

/**
 * The new milestones of `groups`: ordered, numbered after `first` and checked. Each depends on `drains`, on the new ones its
 * issues depend on and on all those `existingOf` names for the rest. `stuck` are the ids no order can place.
 */
function orderedMilestones(groups: number[][], issues: Issues, sizing: PrSizing, first: number, drains: string[], existingOf: (n: number) => string[] = () => []) {
  const scored = groups.map((members) => ({ members, ...scoreOf(members, issues) }));
  const owner = new Map(scored.flatMap((g, i) => g.members.map((n) => [n, i] as const)));
  const depsOf = (members: number[]): number[] => members.flatMap((n) => issues[String(n)].depends_on ?? []);
  const needs = scored.map((g, i) => new Set(depsOf(g.members).map((d) => owner.get(d)).filter((o): o is number => o !== undefined && o !== i)));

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
  const id = (i: number): string => `M${first + order.indexOf(i) + 1}`;
  /** The milestones that list an open dependency, new or existing. */
  const milestonesOf = (n: number): string[] => {
    const i = owner.get(n);
    if (i !== undefined) return [id(i)];
    return isDone(issues[String(n)]) ? [] : existingOf(n);
  };
  const parentsOf = (members: number[], self: string): string[] =>
    [...new Set(depsOf(members).map(milestonesOf).filter((listing) => !listing.includes(self)).flat())].sort();
  const milestones = order.map((i): DesignedMilestone => {
    const { members } = scored[i];
    const touch_paths = [...new Set(pathsOf(members, issues))].sort();
    return designed({ id: id(i), issues: members, touch_paths, depends_on: [...drains, ...parentsOf(members, id(i))], pr: null, status: 'pending' }, issues, sizing);
  });
  return { milestones, stuck: [...stuck].map(id), parentsOf };
}

/** Cluster, check and order the initiative-less `ready` issues; see ADR-085 § Design step for the rules. `existing` is the target initiative's milestones: a started one keeps its issues and its id, and new ids continue after the highest started one, since a pending one is re-designed and its id reused. Every proposed milestone also depends on `drains`, the open drain milestones of the target initiative. */
export function designInitiative(issues: Issues, sizing: PrSizing, existing: InitiativeMilestone[] = [], drains: string[] = [], defaultTouchPaths: readonly string[] = [], holdLabels: readonly string[] = []): InitiativeProposal {
  const started = existing.filter((m) => isStarted(m, issues));
  const kept = new Set(started.flatMap(reservedIssues));
  const { candidates, excluded } = candidatesOf(issues, kept, holdLabels);
  const groups = groupBySurface(issues, sizing, candidates, { defaultTouchPaths, topicOf });
  const { milestones, stuck } = orderedMilestones(groups, issues, sizing, highestId(started), drains);
  return { candidates, milestones, excluded, cycles: stuck.sort() };
}

/** Whether `entry` belongs to another initiative or milestone than `milestone` of `id`. */
const leftMilestone = (entry: QueueIssue | undefined, id: string, milestone: string): boolean =>
  movedAway(entry, id, milestone) || (entry?.milestone_id !== undefined && entry.milestone_id !== milestone);

/** The issues `m` still holds in initiative `id`, excluding dropped entries and any that moved to another milestone. */
const activeReserved = (id: string, m: InitiativeMilestone, issues: Issues): number[] =>
  reservedIssues(m).filter((n) => !leftMilestone(issues[String(n)], id, m.id));

/**
 * One round of `designExtension`: `milestones` are the `existing` ones in their order, grown by the `candidates` they took, then the
 * new ones. A free issue whose new milestone would close a cycle with an existing one is `excluded` as `would-cycle`, and the
 * round starts over with it in `cyclic`.
 */
function extensionRound(id: string, issues: Issues, sizing: PrSizing, existing: InitiativeMilestone[], defaultTouchPaths: readonly string[], holdLabels: readonly string[], cyclic: ReadonlySet<number> = new Set()) {
  // An issue held elsewhere comes back to an open milestone, so it stays listed there; one that left for good or moved to another milestone does not.
  const live = existing.map((m) => {
    if (!isMilestoneOpen(m)) return reservedIssues(m);
    const { permanent } = droppedSets(m.dropped);
    return m.issues.filter((n) => !permanent.has(n) && !leftMilestone(issues[String(n)], id, m.id));
  });
  const started = new Set(existing.flatMap((m, i) => (isStarted(m, issues, id) ? live[i] : [])));
  const listed = new Set(existing.flatMap((m, i) => (m.status === 'pending' && !m.drain ? live[i] : [])));
  const { candidates, excluded } = candidatesOf(issues, started, holdLabels, listed, cyclic);
  const free = new Set(candidates);
  const index = new Map(existing.map((m, i) => [m.id, i]));
  const drains = openDrainIds(existing);
  // Only an open non-drain milestone delivers its issues, for its edges and for what depends on it: a finished or drain milestone
  // is over by its status alone, so its issue-level edges cannot block later work.
  const delivers = (m: InitiativeMilestone): boolean => isMilestoneOpen(m) && !m.drain;
  const fixed = existing.map((m, i): FixedGroup => ({
    beforeNew: drains.includes(m.id),
    members: delivers(m) ? live[i] : [],
    open: !isStarted(m, issues, id) && finishedAs(id, m, issues) === null,
    // A reopened issue the milestone dropped is still listed there, so it cannot take that one a second time.
    refuses: new Set(m.issues.filter((n) => free.has(n))),
    after: (m.depends_on ?? []).flatMap((d) => index.get(d) ?? []),
    uncounted: new Set((m.dropped ?? []).map((d) => d.issue)),
    over: isMilestoneOver(id, m, issues),
  }));
  const groups = groupBySurface(issues, sizing, candidates, { defaultTouchPaths, topicOf, fixed });
  // After the joins: an issue a milestone takes in this round is delivered by it.
  const listedBy = (n: number): string[] => existing.filter((_, i) => groups[i].includes(n)).map((m) => m.id);
  const { milestones: fresh, stuck, parentsOf } = orderedMilestones(groups.slice(existing.length), issues, sizing, highestId(existing), drains, listedBy);
  const units = groups.map((members, i): Unit => ({ members, fixed: i < existing.length ? i : null }));
  const waitsOnItself = selfWaitTest(issues, fixed, candidates);
  const closing = fresh.filter((m) => waitsOnItself({ members: m.issues, fixed: null }, units));
  // One that can be ordered among the new ones closes its cycle through an existing milestone.
  const barred = closing.filter((m) => !stuck.includes(m.id)).flatMap((m) => m.issues);
  if (barred.length) return extensionRound(id, issues, sizing, existing, defaultTouchPaths, holdLabels, new Set([...cyclic, ...barred]));
  const grown = existing.map((m, i): InitiativeMilestone => {
    const added = groups[i].filter((n) => free.has(n)).sort(byNumber);
    if (!added.length) return m;
    const paths = [...(m.touch_paths ?? pathsOf(activeReserved(id, m, issues), issues)), ...pathsOf(added, issues)];
    return { ...m, issues: [...m.issues, ...added], touch_paths: [...new Set(paths)].sort(), depends_on: [...new Set([...(m.depends_on ?? []), ...parentsOf(added, m.id)])] };
  });
  return { candidates, excluded, milestones: [...grown, ...fresh], cycles: [...new Set([...stuck, ...closing.map((m) => m.id)])].sort() };
}

/**
 * What initiative `id` gains from the free `ready` issues without being designed again (ADR-085 § Design step): every existing
 * milestone keeps its id, issues and `depends_on`, a not started one may take more, and what none takes becomes new milestones.
 * `cycles` and the budgets judge only what this proposes. An issue left out in one round may have a place among the milestones as
 * that round leaves them, so rounds follow until one places nothing: a later run on the result is that last round again.
 */
export function designExtension(id: string, issues: Issues, sizing: PrSizing, existing: InitiativeMilestone[], defaultTouchPaths: readonly string[] = [], holdLabels: readonly string[] = []): ExtensionProposal {
  const placed = new Set<number>();
  const next = (milestones: InitiativeMilestone[]) => {
    const round = extensionRound(id, issues, sizing, milestones, defaultTouchPaths, holdLabels);
    for (const n of round.candidates) placed.add(n);
    return round;
  };
  let round = next(existing);
  while (round.candidates.length && !round.cycles.length) round = next(round.milestones);
  const extended = existing.flatMap((m, i): Extension[] => {
    const { issues: all, touch_paths = [], depends_on = [] } = round.milestones[i];
    const added = all.slice(m.issues.length);
    if (!added.length) return [];
    return [{ id: m.id, added, issues: all, touch_paths, depends_on, budget: milestoneBudget([...activeReserved(id, m, issues), ...added], issues, sizing) }];
  });
  return {
    candidates: [...placed].sort(byNumber),
    milestones: round.milestones.slice(existing.length).map((m) => designed(m, issues, sizing)),
    excluded: round.excluded.filter((e) => !placed.has(e.issue)),
    cycles: round.cycles,
    extended,
  };
}

const installed = (m: DesignedMilestone): InitiativeMilestone => ({ id: m.id, issues: m.issues, touch_paths: m.touch_paths, depends_on: m.depends_on, pr: null, status: 'pending' });

/** Takes from the `taken` entries of `next` the claim an ended drain milestone still has on them. */
function freeFromEndedDrains(next: QueueJson, taken: number[]): void {
  const freed = withoutEndedDrainClaims(next);
  for (const n of taken) if (next.issues?.[String(n)]) next.issues[String(n)] = freed[String(n)];
}

/** The queue with an extension installed in `initiatives.<id>`: a milestone that takes nothing is left as it is, the new ones are appended. The input is not mutated and nothing is claimed. */
export function applyExtension(queue: QueueJson, id: string, proposal: ExtensionProposal): QueueJson {
  const next = structuredClone(queue);
  const initiative = next.initiatives![id];
  for (const m of initiative.milestones) {
    const gain = proposal.extended.find((e) => e.id === m.id);
    if (!gain) continue;
    m.issues = gain.issues;
    if (gain.touch_paths.length) m.touch_paths = gain.touch_paths;
    if (gain.depends_on.length) m.depends_on = gain.depends_on;
  }
  freeFromEndedDrains(next, [...proposal.extended.flatMap((e) => e.added), ...proposal.milestones.flatMap((m) => m.issues)]);
  initiative.milestones.push(...proposal.milestones.map(installed));
  initiative.status = 'active';
  return next;
}

/** The queue with `initiatives.<id>` installed from a proposal (ADR-085 § Design step): started milestones of an existing initiative stay verbatim, every proposed milestone lands `pending` without its design-only fields. `drains` are new drain milestones, installed ahead of the proposed ones; with nothing proposed the pending milestones stay and wait on them too. The input is not mutated and nothing is claimed; the only `issues` entries touched are proposed ones an ended drain still claims, which lose that claim. */
export function applyInitiative(queue: QueueJson, id: string, topic: string, proposal: InitiativeProposal, settings: Pick<Initiative, 'brief' | 'stop_rules' | 'perpetual'> = {}, drains: InitiativeMilestone[] = []): QueueJson {
  const current = queue.initiatives?.[id];
  const issues = queue.issues ?? {};
  const kept = [...(current?.milestones ?? []), ...drains].filter((m) => isStarted(m, issues));
  const fresh = proposal.milestones.map(installed);
  const pending = fresh.length ? [] : (current?.milestones ?? []).filter((m) => !isStarted(m, issues)).map((m) => ({ ...structuredClone(m), depends_on: [...drains.map((d) => d.id), ...(m.depends_on ?? [])] }));
  // A started milestone may name a parent that was over without ever starting; that parent leaves with the old plan, and a new
  // milestone under its id is not the parent.
  const ids = new Set([...kept, ...pending].map((m) => m.id));
  const started = structuredClone(kept).map((m) => (m.depends_on ? { ...m, depends_on: m.depends_on.filter((d) => ids.has(d)) } : m));
  const next = structuredClone(queue);
  freeFromEndedDrains(next, fresh.flatMap((m) => m.issues));
  next.initiatives = { ...next.initiatives, [id]: { ...current, topic: current?.topic ?? topic, status: 'active', ...settings, milestones: [...started, ...pending, ...fresh] } };
  return next;
}
