import { DONE_STATUSES } from './campaign-status/queue.ts';
import { waitReason } from './campaign-status/blocked-classes.ts';
import type { Initiative, InitiativeMilestone, QueueIssue } from './campaign-status/types.ts';
import { affinityScore, isAreaLabel, type PrSizing } from './pr-sizing.ts';
import { isFilePath, knownPaths, mayTouch, touchPathsOverlap } from './stack-parent.ts';
import { bareSize, domainsOf, unitLoc } from './unit-size.ts';

// Pure grouping of related issues into one LLM-sized unit (`wave_scheduling.pr_sizing`). Candidates are
// taken in ascending issue order and joined greedily (single link): a candidate joins the group it is
// most related to when that pair reaches `join_threshold`, or when both are small and name the same file, the would-be group's mean pairwise score
// reaches `mean_threshold`, and the group stays inside `max_issues`, `max_criteria`, `max_loc`,
// `max_files` and `max_domains`. `staysAlone` names the issues that are never grouped.

export type GroupOptions = {
  /** For a milestone: there the budgets alone limit the size. */
  anySize?: boolean;
  /** An issue without parsed acceptance criteria may be grouped: the plan of the group writes them. */
  bareCriteria?: boolean;
  defaultTouchPaths?: readonly string[];
};
export type ProposedGroup = { lead: number; members: number[]; score: number };

type Issues = Record<string, QueueIssue>;

const files = (issues: Issues, members: number[]): number =>
  new Set(members.flatMap((n) => issues[String(n)]?.touch_paths ?? [])).size;

const domains = (issues: Issues, members: number[]): number =>
  domainsOf(members.flatMap((n) => issues[String(n)]?.touch_paths ?? [])).size;

const criteria = (issues: Issues, members: number[]): number => members.reduce((n, m) => n + (issues[String(m)]?.ac_count ?? 0), 0);

const SMALL: ReadonlySet<string> = new Set(['xs', 's']);
const isSmall = (issue: QueueIssue | undefined): boolean => SMALL.has(bareSize(issue?.size));

/** The protected globs, the labels that ask for the same, and the config's `default_touch_paths`: an issue that carries one of those has no known paths. */
export type SoloZones = { solo_paths: readonly string[]; solo_labels?: readonly string[]; defaultTouchPaths?: readonly string[] };

/** An issue with unknown paths may touch anything, so with `solo_paths` set it counts as touching them. */
const touchesSoloPath = (issue: QueueIssue, { solo_paths: solo, defaultTouchPaths = [] }: SoloZones): boolean =>
  solo.length > 0 && (!issue.touch_paths?.length || issue.touch_paths.some((p) => defaultTouchPaths.includes(p) || solo.some((g) => mayTouch(p, g))));

/** Risky work is reviewed in a pull request of its own, whoever proposes to group it: a security review, a wait on the owner, a label of `solo_labels`, or a path of `solo_paths`. */
export const needsOwnPr = (issue: QueueIssue, issues: Issues, zones: SoloZones): boolean =>
  issue.route?.security_review_required === true || waitReason(issue, issues, null).owner || (issue.labels ?? []).some((l) => zones.solo_labels?.includes(l)) || touchesSoloPath(issue, zones);

/**
 * Work that gets a pull request of its own: no parsed acceptance criteria unless `bareCriteria`, a separate revert unit (`migration_slot`), a demoted
 * group (`planDemoteGroup`), risky work (`needsOwnPr`), or a size label above `s`
 * unless `anySize`. The owner label is not read: it is also the park label, which outlives the park.
 */
const staysAlone = (issue: QueueIssue | undefined, issues: Issues, sizing: PrSizing, { anySize, bareCriteria, defaultTouchPaths }: GroupOptions): boolean =>
  !issue ||
  (!bareCriteria && (issue.ac_count ?? 0) <= 0) ||
  issue.migration_slot === true ||
  issue.group_demoted === true ||
  needsOwnPr(issue, issues, { solo_paths: sizing.solo_paths, solo_labels: sizing.solo_labels, defaultTouchPaths }) ||
  (!anySize && !isSmall(issue) && Object.hasOwn(sizing.size_loc, bareSize(issue.size)));

/** Both small and naming one same file: they would wait for each other in separate pull requests anyway. A shared pattern, such as a default path, is no evidence of that. */
const shareFile = (a: QueueIssue | undefined, b: QueueIssue | undefined, defaults: readonly string[] = []): boolean =>
  isSmall(a) && isSmall(b) && (a?.touch_paths ?? []).some((p) => isFilePath(p) && !defaults.includes(p) && (b?.touch_paths ?? []).includes(p));

const pair = (issues: Issues, a: number, b: number, sizing: PrSizing): number => affinityScore(issues[String(a)], issues[String(b)], sizing.weights, [a, b]);

const meanPairwise = (issues: Issues, members: number[], sizing: PrSizing): number => {
  let sum = 0;
  let count = 0;
  for (let i = 0; i < members.length; i++) {
    for (let j = i + 1; j < members.length; j++) {
      sum += pair(issues, members[i], members[j], sizing);
      count++;
    }
  }
  return count === 0 ? 0 : sum / count;
};

const fits = (issues: Issues, members: number[], sizing: PrSizing): boolean =>
  members.length <= sizing.max_issues &&
  criteria(issues, members) <= sizing.max_criteria &&
  unitLoc(members.map((issue) => ({ issue, size: issues[String(issue)]?.size })), sizing).loc <= sizing.max_loc &&
  files(issues, members) <= sizing.max_files &&
  domains(issues, members) <= sizing.max_domains;

/**
 * Every candidate lands in exactly one group, lead = lowest member; a lone issue is a group of one with score 0. Groups come back
 * ordered by lead.
 */
export function proposeGroups(issues: Issues, sizing: PrSizing, candidates: number[], opts: GroupOptions = {}): ProposedGroup[] {
  const alone = (n: number): boolean => staysAlone(issues[String(n)], issues, sizing, opts);
  const groups: Array<{ members: number[]; score: number }> = [];
  for (const n of [...candidates].sort((a, b) => a - b)) {
    let best: { group: (typeof groups)[number]; link: number } | null = null;
    if (!alone(n)) {
      for (const group of groups) {
        if (group.members.some(alone)) continue;
        const link = Math.max(...group.members.map((m) => pair(issues, m, n, sizing)));
        const members = [...group.members, n];
        const related = link >= sizing.join_threshold || group.members.some((m) => shareFile(issues[String(m)], issues[String(n)], opts.defaultTouchPaths));
        if (!related || meanPairwise(issues, members, sizing) < sizing.mean_threshold || !fits(issues, members, sizing)) continue;
        if (!best || link > best.link) best = { group, link };
      }
    }
    if (best) {
      best.group.members.push(n);
      best.group.score = Math.max(best.group.score, best.link);
    } else {
      groups.push({ members: [n], score: 0 });
    }
  }
  return groups.map((g) => ({ lead: g.members[0], members: g.members, score: g.score }));
}

/** An issue without a known size label counts as this one, so a milestone of unlabelled issues still ends at `max_loc`. */
const UNSIZED = 'm';

/** An issue without parsed criteria counts as this many while `topic_issues` lets it join: its plan writes them, so a milestone of such issues still ends at `max_criteria`. */
const UNPARSED_CRITERIA = 5;

/** A milestone that exists, as `groupBySurface` sees it: it is never merged with another one and never loses a member. */
export type FixedGroup = {
  members: number[];
  /** Takes candidates. */
  open: boolean;
  /** Candidates it takes none of, though it is open. */
  refuses?: ReadonlySet<number>;
  /** Indices of the fixed groups it depends on. */
  after: number[];
  /** Every new milestone depends on it. */
  beforeNew?: boolean;
  /** Members another lane holds: they take no room in its budgets, unless `topic_issues` is set. */
  uncounted?: ReadonlySet<number>;
  /** It no longer holds those that depend on it (`isMilestoneOver`). */
  over?: boolean;
};

/** A milestone while issues are grouped; `fixed` is the index of the existing one it is, null for a new one. */
export type Unit = { members: number[]; fixed: number | null };

const isOpenIssue = (issues: Issues, n: number): boolean => !DONE_STATUSES.includes(issues[String(n)]?.status ?? '');

/** The open dependencies outside `members` of those of them that are in `of`. */
const openNeeds = (issues: Issues, members: number[], of: number[] = members): number[] =>
  of.filter((n) => isOpenIssue(issues, n)).flatMap((n) => issues[String(n)]?.depends_on ?? []).filter((d) => isOpenIssue(issues, d) && !members.includes(d));

/**
 * The test whether `unit`, in place of the ones of `units` it takes in, would wait on itself. The walk goes from milestone to
 * milestone, not from issue to issue: two may list one issue, and one may list none and still pass its edges on. A milestone waits
 * on those it depends on and on every one that lists an open dependency it does not list itself; an issue no milestone lists is a
 * unit of its own. A new milestone, made of `candidates` only, waits on what is behind each `beforeNew` one, but not on that one's
 * own issues: a drain is over by its status, whatever they wait on.
 */
export function selfWaitTest(issues: Issues, fixed: readonly FixedGroup[], candidates: readonly number[]): (unit: Unit, units: readonly Unit[]) => boolean {
  const free = new Set(candidates);
  const beforeNew = fixed.flatMap((f) => (f.beforeNew ? f.after : []));
  const after = (u: Unit): number[] => {
    if (u.fixed !== null) return fixed[u.fixed].after;
    return u.members.every((n) => free.has(n)) ? beforeNew : [];
  };
  return (unit, units) => {
    const isTakenIn = (u: Unit): boolean => (u.fixed === null ? unit.members.includes(u.members[0]) : u.fixed === unit.fixed);
    const all = [unit, ...units.filter((u) => !isTakenIn(u))];
    const listing = (n: number): Unit[] => {
      const found = all.filter((u) => u.members.includes(n));
      if (found.length) return found;
      const alone: Unit = { members: [n], fixed: null };
      all.push(alone);
      return [alone];
    };
    const parents = (u: Unit): Unit[] => [...after(u).flatMap((i) => all.find((o) => o.fixed === i) ?? []), ...openNeeds(issues, u.members).flatMap(listing)];
    const behind = new Set(parents(unit));
    // The set grows while it is walked, so each unit is visited once.
    for (const u of behind) for (const parent of parents(u)) behind.add(parent);
    return behind.has(unit);
  };
}

/**
 * The ones of `units` that hold `unit` back in a wave (`openParents`), directly or through each other. `selfWaitTest` walks more: here
 * a milestone that is over holds nothing, an issue no milestone lists holds only what needs it, and a new milestone waits on the drains.
 */
function holdersOf(issues: Issues, fixed: readonly FixedGroup[], candidates: readonly number[]): (unit: Unit, units: readonly Unit[]) => Set<Unit> {
  const free = new Set(candidates);
  const after = (u: Unit): number[] => (u.fixed === null ? [...fixed.keys()].filter((i) => fixed[i].beforeNew) : fixed[u.fixed].after.filter((i) => !fixed[i].over));
  return (unit, units) => {
    const parents = (u: Unit): Unit[] => {
      const needs = openNeeds(issues, u.members, u.members.filter((n) => free.has(n)));
      return units.filter((o) => (o.fixed !== null && after(u).includes(o.fixed)) || o.members.some((n) => needs.includes(n)));
    };
    const behind = new Set(parents(unit));
    for (const u of behind) for (const parent of parents(u)) behind.add(parent);
    return behind;
  };
}

/** What `groupBySurface` needs beside the issues and the budgets; every part is optional. */
export type SurfaceOptions = {
  defaultTouchPaths?: readonly string[];
  /** Two issues of different topics never share a milestone. */
  topicOf?: (issue: QueueIssue) => string | null;
  fixed?: readonly FixedGroup[];
};

/**
 * Milestones by surface, for the initiative design. Two issues of one topic belong together when they name an overlapping path
 * somebody narrowed, share an `area` label, or reach `join_threshold` with their other signals (one epic, one milestone plan, or a
 * dependency inside one forge milestone). A candidate takes in every group it belongs to, the closest first, as long as the budgets
 * of `sizing` hold and no milestone would wait on itself, so an issue that links two groups makes them one. All candidates go in one
 * call, because such a wait can run through another topic. The mean score is not read: a chain of issues along one surface is one
 * surface. A candidate tries the `fixed` groups first and ends in at most one. With `topic_issues` set, groups of one topic that share
 * no surface are then joined too, up to that many issues, under the same budgets, unless one of the two would then wait on a milestone
 * it does not wait on alone. Returns the `fixed` groups in their order, what they took appended, then the new ones ordered by lead, like
 * `proposeGroups`.
 */
export function groupBySurface(issues: Issues, sizing: PrSizing, candidates: number[], { defaultTouchPaths = [], topicOf = () => null, fixed = [] }: SurfaceOptions = {}): number[][] {
  const known = [...new Set([...candidates, ...fixed.flatMap((f) => f.members)])];
  const entry = (n: number): QueueIssue => issues[String(n)] ?? ({} as QueueIssue);
  const each = (change: (issue: QueueIssue) => Partial<QueueIssue>): Issues => Object.fromEntries(known.map((n) => [n, { ...entry(n), ...change(entry(n)) }]));
  const sized = each(({ size, ac_count }) => ({
    ...(Object.hasOwn(sizing.size_loc, bareSize(size)) ? {} : { size: UNSIZED }),
    ...(sizing.topic_issues === null || (ac_count ?? 0) > 0 ? {} : { ac_count: UNPARSED_CRITERIA }),
  }));
  const narrowed = each(({ touch_paths }) => ({ touch_paths: knownPaths(touch_paths, [...defaultTouchPaths]) }));
  const alone = new Set(known.filter((n) => staysAlone(issues[String(n)], issues, sizing, { anySize: true, bareCriteria: sizing.topic_issues !== null, defaultTouchPaths })));
  const paths = (n: number): string[] => narrowed[String(n)].touch_paths ?? [];
  const areas = (n: number): string[] => (entry(n).labels ?? []).filter(isAreaLabel);
  const topics = new Map(known.map((n) => [n, topicOf(entry(n))]));
  const belong = (a: number, b: number): boolean =>
    topics.get(a) === topics.get(b) &&
    (touchPathsOverlap(paths(a), paths(b)) || areas(a).some((l) => areas(b).includes(l)) || pair(narrowed, a, b, sizing) >= sizing.join_threshold);

  let groups: Unit[] = fixed.map((f, i) => ({ members: f.members, fixed: i }));
  const waitsOnItself = selfWaitTest(issues, fixed, candidates);
  const topicIssues = sizing.topic_issues;
  // A held member may come back. It keeps its place with `topic_issues` set, since there any issue of the topic could fill it.
  const counted = (members: number[], into: FixedGroup | undefined): number[] => topicIssues !== null ? members : members.filter((m) => !(into?.uncounted?.has(m) && into.members.includes(m)));
  for (const n of [...candidates].sort((a, b) => a - b)) {
    const link = (group: Unit): number => Math.max(...group.members.map((m) => pair(narrowed, m, n, sizing)));
    // An owner may have put two topics into one milestone; it takes neither.
    const takes = (g: Unit): boolean => g.fixed === null || (fixed[g.fixed].open && g.members.every((m) => topics.get(m) === topics.get(n)));
    const near = alone.has(n)
      ? []
      : groups
          .filter((g) => !g.members.some((m) => alone.has(m)) && takes(g) && g.members.some((m) => belong(m, n)))
          .sort((a, b) => Number(a.fixed === null) - Number(b.fixed === null) || link(b) - link(a) || a.members[0] - b.members[0]);
    let joined: Unit = { members: [n], fixed: null };
    let left = near;
    // A refused group is tried again after each join: the group it waited on may be inside by then.
    for (let tried = -1; tried !== left.length; ) {
      tried = left.length;
      for (const group of left) {
        if (group.fixed !== null && joined.fixed !== null) continue;
        const merged: Unit = { members: [...group.members, ...joined.members], fixed: group.fixed ?? joined.fixed };
        const seed: FixedGroup | undefined = fixed[merged.fixed ?? -1];
        if (merged.members.some((m) => seed?.refuses?.has(m))) continue;
        if (!fits(sized, counted(merged.members, seed), sizing) || waitsOnItself(merged, groups)) continue;
        joined = merged;
        left = left.filter((g) => g !== group);
      }
    }
    if (joined.fixed === null) joined.members.sort((a, b) => a - b);
    groups = [...groups.filter((g) => !near.includes(g) || left.includes(g)), joined];
  }
  if (topicIssues !== null) {
    const topicOfAll = (g: Unit): string | null => (g.members.every((m) => !alone.has(m) && topics.get(m) === topics.get(g.members[0])) ? (topics.get(g.members[0]) ?? null) : null);
    const holders = holdersOf(issues, fixed, candidates);
    const joins = (target: Unit, group: Unit): boolean => {
      const members = [...target.members, ...group.members];
      if (topicOfAll(target) !== topicOfAll(group) || members.length > topicIssues || !fits(sized, members, sizing)) return false;
      const merged: Unit = { members, fixed: target.fixed };
      if (group.members.some((m) => fixed[target.fixed ?? -1]?.refuses?.has(m)) || waitsOnItself(merged, groups)) return false;
      const [one, other] = [holders(target, groups), holders(group, groups)];
      return [...holders(merged, groups)].every((u) => one.has(u) && other.has(u));
    };
    const joinable = groups.filter((g) => topicOfAll(g) !== null);
    const fresh = joinable.filter((g) => g.fixed === null).sort((a, b) => a.members[0] - b.members[0]);
    const targets = [...joinable.filter((g) => g.fixed !== null && fixed[g.fixed].open).sort((a, b) => a.fixed! - b.fixed!), ...fresh];
    for (const target of targets) {
      // From the first again after each join: the group a refused one waited on may be inside by then.
      const next = (): Unit | undefined => (groups.includes(target) ? fresh.find((g) => g !== target && groups.includes(g) && joins(target, g)) : undefined);
      for (let group = next(); group; group = next()) {
        const taken = group;
        groups = groups.filter((g) => g !== taken);
        target.members = [...target.members, ...taken.members];
        if (target.fixed === null) target.members.sort((a, b) => a - b);
      }
    }
  }
  const held = fixed.map((_, i) => groups.find((g) => g.fixed === i)!.members);
  return [...held, ...groups.filter((g) => g.fixed === null).map((g) => g.members).sort((a, b) => a[0] - b[0])];
}

export type MilestoneDropReason = 'closed' | 'claimed-elsewhere' | 'moved';
export type MilestoneDrop = { initiative: string; milestone: string; issue: number; reason: MilestoneDropReason };
/** What `milestoneUnits` asks the caller about an entry, so this module needs nothing from the scheduler. */
export type MilestoneProbe = {
  done: (issue: QueueIssue) => boolean;
  /** Held by another lane, open PR or session. */
  foreign: (issue: QueueIssue) => boolean;
  /** Runnable now. */
  candidate: (issue: QueueIssue) => boolean;
};
export type MilestoneUnit = { initiative: string; milestone: string; candidates: number[]; drops: Array<Pick<MilestoneDrop, 'issue' | 'reason'>> };

/** Split a milestone's `dropped` log: `permanent` issues left for good, `held` ones are transient `claimed-elsewhere`. */
export function droppedSets(dropped: ReadonlyArray<{ issue: number; reason: string }> = []): { permanent: Set<number>; held: Set<number> } {
  const held = new Set(dropped.filter((d) => d.reason === 'claimed-elsewhere').map((d) => d.issue));
  const permanent = new Set(dropped.filter((d) => d.reason !== 'claimed-elsewhere').map((d) => d.issue));
  return { permanent, held };
}

/** Whether `entry` works for another initiative or milestone than `milestone` of `initiative`, whatever that milestone lists. */
export const movedAway = (entry: QueueIssue | undefined, initiative: string, milestone: string): boolean =>
  entry?.initiative !== undefined && (entry.initiative !== initiative || entry.milestone_id !== milestone);

export const isMilestoneOpen = (m: InitiativeMilestone): boolean => m.status === 'pending' || m.status === 'in-flight';

/** A drain milestone ends with its pull requests, so once it is over it has no say in an issue it leaves unfinished. */
export const isEndedDrain = (m: InitiativeMilestone): boolean => m.drain !== undefined && !isMilestoneOpen(m);

/**
 * How `m` of initiative `id` ended, or null while a listed issue is left. An issue has left once it is done, was dropped for
 * good or works for another milestone; the milestone is `merged` when one that stayed did.
 */
export function finishedAs(id: string, m: InitiativeMilestone, issues: Issues): 'merged' | 'closed' | null {
  const { permanent } = droppedSets(m.dropped);
  const entry = (n: number): QueueIssue | undefined => issues[String(n)];
  if (!m.issues.length || !m.issues.every((n) => permanent.has(n) || DONE_STATUSES.includes(entry(n)?.status ?? '') || movedAway(entry(n), id, m.id))) return null;
  return m.issues.some((n) => entry(n)?.status === 'merged' && !movedAway(entry(n), id, m.id)) ? 'merged' : 'closed';
}

/**
 * Whether a milestone no longer holds those that depend on it: it is `merged` or `closed`, or each issue it lists is done or has left
 * it for good, since the recorded status follows only when the drops are written. A drain milestone is over by its status
 * alone, which the forge sync sets from its exit condition (`pr-drain.ts`).
 */
export const isMilestoneOver = (id: string, m: InitiativeMilestone, issues: Issues): boolean => !isMilestoneOpen(m) || (!m.drain && finishedAs(id, m, issues) !== null);

/** The `depends_on` milestones `m` of initiative `id` still waits on: those not over (`isMilestoneOver`). */
export function openParents(id: string, ini: Initiative, m: InitiativeMilestone, issues: Issues): string[] {
  return (m.depends_on ?? []).filter((d) => !ini.milestones.some((x) => x.id === d && isMilestoneOver(id, x, issues)));
}

/**
 * Issue → the open milestones it waits on, for the issues of each milestone of an active initiative that has any. An issue that a
 * milestone free to plan lists is not held, nor an `urgent` one, nor what either reaches through `depends_on`: holding those would
 * block the work that opens the milestone.
 */
export function waitingOnMilestones(issues: Issues, initiatives: Record<string, Initiative>, urgent: Iterable<number> = []): Map<number, string[]> {
  const waiting = new Map<number, string[]>();
  const needed = new Set(urgent);
  for (const [id, ini] of Object.entries(initiatives)) {
    if (ini.status !== 'active') continue;
    for (const m of ini.milestones.filter(isMilestoneOpen)) {
      const { permanent } = droppedSets(m.dropped);
      const members = m.issues.filter((n) => !permanent.has(n) && !movedAway(issues[String(n)], id, m.id));
      const parents = openParents(id, ini, m, issues);
      if (!parents.length) for (const n of members) needed.add(n);
      else for (const n of members) waiting.set(n, parents.map((p) => `${id}/${p}`));
    }
  }
  // The set grows while it is walked, so each issue reached through `depends_on` is visited once.
  for (const n of needed) {
    waiting.delete(n);
    for (const d of issues[String(n)]?.depends_on ?? []) needed.add(d);
  }
  return waiting;
}

/**
 * The initiative milestones that can plan now: the initiative is `active`, the milestone `pending` or
 * `in-flight`, no `depends_on` milestone open (`openParents`). Per listed issue, in listed order: a done entry leaves as
 * `closed`, one naming another initiative or milestone as `moved`, one held by another lane as
 * `claimed-elsewhere`; a runnable one is a candidate. An issue absent from the queue (not yet synced) and one
 * already recorded in `dropped` are neither. A milestone with neither candidate nor new drop is omitted.
 */
export function milestoneUnits(issues: Issues, initiatives: Record<string, Initiative>, probe: MilestoneProbe): MilestoneUnit[] {
  const out: MilestoneUnit[] = [];
  for (const [id, ini] of Object.entries(initiatives)) {
    if (ini.status !== 'active') continue;
    for (const m of ini.milestones) {
      if (!isMilestoneOpen(m) ||openParents(id, ini, m, issues).length) continue;
      const { permanent, held } = droppedSets(m.dropped);
      const unit: MilestoneUnit = { initiative: id, milestone: m.id, candidates: [], drops: [] };
      for (const n of m.issues) {
        const entry = issues[String(n)];
        if (!entry || permanent.has(n)) continue;
        if (probe.done(entry)) unit.drops.push({ issue: n, reason: 'closed' });
        else if (movedAway(entry, id, m.id)) unit.drops.push({ issue: n, reason: 'moved' });
        else if (probe.foreign(entry)) {
          if (!held.has(n)) unit.drops.push({ issue: n, reason: 'claimed-elsewhere' });
        } else if (probe.candidate(entry)) unit.candidates.push(n);
      }
      if (unit.candidates.length || unit.drops.length) out.push(unit);
    }
  }
  return out;
}

/**
 * The `initiatives` section with each drop appended to its milestone's `dropped` as `{issue, reason, at}`.
 * `issues` is never edited, so every entry's `milestone_id` still resolves to a milestone that lists it. A
 * repeated `(issue, reason)` is skipped; a milestone whose listed issues have all left permanently (`closed`
 * or `moved`, not `claimed-elsewhere`) ends as `finishedAs` says, except a drain milestone (`isMilestoneOver`). Pure.
 */
export function applyMilestoneDrops(initiatives: Record<string, Initiative>, drops: MilestoneDrop[], at: string, issues: Issues = {}): Record<string, Initiative> {
  const next = structuredClone(initiatives);
  for (const d of drops) {
    const m = next[d.initiative]?.milestones.find((x) => x.id === d.milestone);
    if (!m) continue;
    const dropped = (m.dropped ??= []);
    if (!dropped.some((x) => x.issue === d.issue && x.reason === d.reason)) {
      if (d.reason === 'claimed-elsewhere') {
        if (!dropped.some((x) => x.issue === d.issue)) dropped.push({ issue: d.issue, reason: d.reason, at });
      } else {
        const priorHeld = dropped.findIndex((x) => x.issue === d.issue && x.reason === 'claimed-elsewhere');
        if (priorHeld !== -1) dropped[priorHeld] = { issue: d.issue, reason: d.reason, at };
        else dropped.push({ issue: d.issue, reason: d.reason, at });
      }
    }
    if (isMilestoneOpen(m) && !m.drain) m.status = finishedAs(d.initiative, m, issues) ?? m.status;
  }
  return next;
}
