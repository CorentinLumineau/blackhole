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

/** The protected globs, and the config's `default_touch_paths`: an issue that carries one of those has no known paths. */
export type SoloZones = { solo_paths: readonly string[]; defaultTouchPaths?: readonly string[] };

/** An issue with unknown paths may touch anything, so with `solo_paths` set it counts as touching them. */
const touchesSoloPath = (issue: QueueIssue, { solo_paths: solo, defaultTouchPaths = [] }: SoloZones): boolean =>
  solo.length > 0 && (!issue.touch_paths?.length || issue.touch_paths.some((p) => defaultTouchPaths.includes(p) || solo.some((g) => mayTouch(p, g))));

/** Risky work is reviewed in a pull request of its own, whoever proposes to group it: a security review, a wait on the owner, or a path of `solo_paths`. */
export const needsOwnPr = (issue: QueueIssue, issues: Issues, zones: SoloZones): boolean =>
  issue.route?.security_review_required === true || waitReason(issue, issues, null).owner || touchesSoloPath(issue, zones);

/**
 * Work that gets a pull request of its own: no parsed acceptance criteria, a separate revert unit (`migration_slot`), a demoted
 * group (`planDemoteGroup`), risky work (`needsOwnPr`), or a size label above `s`
 * unless `anySize`. The owner label is not read: it is also the park label, which outlives the park.
 */
const staysAlone = (issue: QueueIssue | undefined, issues: Issues, sizing: PrSizing, { anySize, defaultTouchPaths }: GroupOptions): boolean =>
  !issue ||
  (issue.ac_count ?? 0) <= 0 ||
  issue.migration_slot === true ||
  issue.group_demoted === true ||
  needsOwnPr(issue, issues, { solo_paths: sizing.solo_paths, defaultTouchPaths }) ||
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

/**
 * Whether one unit of `members` would wait on itself: a `depends_on` path leaves it through another unit and comes back.
 * `unitOf` names the unit of a candidate and is undefined for any other issue, whose dependencies are over.
 */
function waitsOnItself(issues: Issues, members: number[], unitOf: (n: number) => number[] | undefined): boolean {
  const inside = new Set(members);
  const parents = (unit: number[]): number[] => unit.flatMap((n) => issues[String(n)]?.depends_on ?? []);
  // The set grows while it is walked, so each issue outside is visited once.
  const outside = new Set(parents(members).filter((n) => !inside.has(n)));
  for (const n of outside) {
    for (const parent of parents(unitOf(n) ?? [])) {
      if (inside.has(parent)) return true;
      outside.add(parent);
    }
  }
  return false;
}

/** What `groupBySurface` needs beside the issues and the budgets; both parts are optional. */
export type SurfaceOptions = {
  defaultTouchPaths?: readonly string[];
  /** Two issues of different topics never share a milestone. */
  topicOf?: (issue: QueueIssue) => string | null;
};

/**
 * Milestones by surface, for the initiative design. Two issues of one topic belong together when they name an overlapping path
 * somebody narrowed, share an `area` label, or reach `join_threshold` with their other signals (one epic, one milestone plan, or a
 * dependency inside one forge milestone). A candidate takes in every group it belongs to, the closest first, as long as the budgets
 * of `sizing` hold and no milestone would wait on itself, so an issue that links two groups makes them one. All candidates go in one
 * call, because such a wait can run through another topic. The mean score is not read: a chain of issues along one surface is one
 * surface. Ordered by lead, like `proposeGroups`.
 */
export function groupBySurface(issues: Issues, sizing: PrSizing, candidates: number[], { defaultTouchPaths = [], topicOf = () => null }: SurfaceOptions = {}): number[][] {
  const each = (change: (issue: QueueIssue) => Partial<QueueIssue>): Issues => Object.fromEntries(candidates.map((n) => [n, { ...issues[String(n)], ...change(issues[String(n)]) }]));
  const sized = each(({ size }) => (Object.hasOwn(sizing.size_loc, bareSize(size)) ? {} : { size: UNSIZED }));
  const narrowed = each(({ touch_paths }) => ({ touch_paths: knownPaths(touch_paths, [...defaultTouchPaths]) }));
  const alone = new Set(candidates.filter((n) => staysAlone(issues[String(n)], issues, sizing, { anySize: true, defaultTouchPaths })));
  const paths = (n: number): string[] => narrowed[String(n)].touch_paths ?? [];
  const areas = (n: number): string[] => (issues[String(n)].labels ?? []).filter(isAreaLabel);
  const topics = new Map(candidates.map((n) => [n, topicOf(issues[String(n)])]));
  const belong = (a: number, b: number): boolean =>
    topics.get(a) === topics.get(b) &&
    (touchPathsOverlap(paths(a), paths(b)) || areas(a).some((l) => areas(b).includes(l)) || pair(narrowed, a, b, sizing) >= sizing.join_threshold);

  let groups: number[][] = [];
  const unitOf = (n: number): number[] | undefined => groups.find((g) => g.includes(n)) ?? (topics.has(n) ? [n] : undefined);
  for (const n of [...candidates].sort((a, b) => a - b)) {
    const link = (group: number[]): number => Math.max(...group.map((m) => pair(narrowed, m, n, sizing)));
    const near = alone.has(n) ? [] : groups.filter((g) => !alone.has(g[0]) && g.some((m) => belong(m, n))).sort((a, b) => link(b) - link(a) || a[0] - b[0]);
    let joined = [n];
    let left = near;
    // A refused group is tried again after each join: the group it waited on may be inside by then.
    for (let tried = -1; tried !== left.length; ) {
      tried = left.length;
      for (const group of left) {
        const members = [...group, ...joined];
        if (!fits(sized, members, sizing) || waitsOnItself(issues, members, unitOf)) continue;
        joined = members;
        left = left.filter((g) => g !== group);
      }
    }
    groups = [...groups.filter((g) => !near.includes(g) || left.includes(g)), joined.sort((a, b) => a - b)];
  }
  return groups.sort((a, b) => a[0] - b[0]);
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
 * The `depends_on` milestones `m` of initiative `id` still waits on. A parent is over once it is `merged` or `closed`, or once
 * each issue it lists is done or has left it for good: the recorded status follows only when the drops are written. A drain
 * milestone is over by its status alone, which the forge sync sets from its exit condition (`pr-drain.ts`).
 */
export function openParents(id: string, ini: Initiative, m: InitiativeMilestone, issues: Issues): string[] {
  const over = (parent: InitiativeMilestone): boolean => !isMilestoneOpen(parent) || (!parent.drain && finishedAs(id, parent, issues) !== null);
  return (m.depends_on ?? []).filter((d) => !ini.milestones.some((x) => x.id === d && over(x)));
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
 * or `moved`, not `claimed-elsewhere`) ends as `finishedAs` says, except a drain milestone (`openParents`). Pure.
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
