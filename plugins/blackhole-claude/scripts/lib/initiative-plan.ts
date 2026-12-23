import * as fs from 'fs';
import * as path from 'path';
import { DONE_STATUSES } from './campaign-status/queue.ts';
import type { Initiative, InitiativeMilestone, QueueIssue, QueueJson } from './campaign-status/types.ts';
import { isObject } from './drain-shape.ts';
import { readJsonFile, writeJsonAtomic } from './fs.ts';
import { isStarted } from './initiative-design.ts';
import { dependencyError } from './state-write-guard.ts';

/**
 * The plan file of an initiative (`schemas/initiative-plan.json`): its owner writes the milestones, a
 * campaign takes the open ones into the queue, and the pull request that ships one writes the result
 * into the same entry. Keys the schema does not name belong to the owner and are carried through.
 */

/** The states of a plan milestone, as in the schema. */
export const PLAN_STATES = ['open', 'started', 'done', 'dropped'] as const;
type PlanState = (typeof PLAN_STATES)[number];
/** One milestone as the owner wrote it; other keys are carried through. */
export type PlanMilestone = {
  id: string;
  title?: string;
  state?: PlanState;
  depends_on?: string[];
  issues?: number[];
  document?: string;
  taken_by?: string;
  pull_requests?: number[];
  finished_at?: string;
  result?: string;
};
/** A plan file that `planFileError` accepts. */
export type PlanFile = { schema_version: 1; title?: string; handover?: boolean; milestones: PlanMilestone[] };
/** A plan with the initiative it belongs to and its path in the repository. */
export type InitiativePlan = { name: string; file: string; plan: PlanFile };

const PLAN_FOLDER = 'documentation/milestones';
const PLAN_NAME = 'plan.json';
const CAMPAIGN = 'blackhole';
const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** One line: these texts are shown to agents beside instructions, so they cannot look like a block of their own. */
const isText = (v: unknown): v is string => typeof v === 'string' && /^[^\n\r]*\S[^\n\r]*$/.test(v);
/** A path that stays in the repository: an agent reads the document it names. */
const isRepoPath = (v: unknown): boolean => isText(v) && !/^[/~]|^[A-Za-z]:|\\|(?:^|\/)\.\.(?:\/|$)/.test(v);
const isNumbers = (v: unknown): boolean => Array.isArray(v) && v.every((n) => Number.isInteger(n) && n > 0);
const isOver = (m: PlanMilestone | undefined): boolean => m?.state === 'done' || m?.state === 'dropped';
const titleOf = (m: PlanMilestone): string => m.title ?? m.id;
const union = (a: number[] | undefined, b: number[]): number[] => [...new Set([...(a ?? []), ...b])].sort((x, y) => x - y);
const refs = (ns: number[]): string => ns.map((n) => `#${n}`).join(', ');

/** What is wrong with a parsed plan file, or `null`. */
export function planFileError(raw: unknown): string | null {
  if (!isObject(raw)) return 'it is not an object';
  if (raw.schema_version !== 1) return `schema_version is ${JSON.stringify(raw.schema_version)}, this version reads 1`;
  if (raw.title !== undefined && !isText(raw.title)) return 'title is not a non-empty line';
  if (raw.handover !== undefined && typeof raw.handover !== 'boolean') return 'handover is not true or false';
  if (!Array.isArray(raw.milestones) || raw.milestones.length === 0) return 'milestones is not a non-empty array';
  const ids = new Set<string>();
  for (const [i, m] of raw.milestones.entries()) {
    if (!isObject(m) || typeof m.id !== 'string' || !ID.test(m.id)) return `milestones[${i}] has no valid id`;
    if (ids.has(m.id)) return `milestone ${m.id} is listed twice`;
    ids.add(m.id);
    if (m.state !== undefined && !PLAN_STATES.some((s) => s === m.state)) return `milestone ${m.id} state ${JSON.stringify(m.state)} is not one of ${PLAN_STATES.join(', ')}`;
    for (const key of ['title', 'taken_by', 'result']) if (m[key] !== undefined && !isText(m[key])) return `milestone ${m.id} ${key} is not a non-empty line`;
    if (m.document !== undefined && !isRepoPath(m.document)) return `milestone ${m.id} document is not a path inside the repository`;
    for (const key of ['issues', 'pull_requests']) if (m[key] !== undefined && !isNumbers(m[key])) return `milestone ${m.id} ${key} is not a list of positive numbers`;
    if (m.finished_at !== undefined && !/^\d{4}-\d{2}-\d{2}T/.test(String(m.finished_at))) return `milestone ${m.id} finished_at is not an ISO 8601 time`;
    if (m.depends_on !== undefined && !(Array.isArray(m.depends_on) && m.depends_on.every((d) => typeof d === 'string'))) return `milestone ${m.id} depends_on is not a list of ids`;
  }
  return dependencyError(raw.milestones);
}

/** Names of the initiatives that have a plan file under `root`. */
function plannedInitiatives(root: string): string[] {
  const folder = path.join(root, PLAN_FOLDER);
  if (!fs.existsSync(folder)) return [];
  return fs.readdirSync(folder).filter((name) => fs.existsSync(path.join(folder, name, PLAN_NAME))).sort();
}

/** The plan of one initiative, or `null` when the repo has no plan file at all. Throws when only other initiatives have one, so a misspelled name is not read as "no plan". */
export function readInitiativePlan(root: string, name: string): InitiativePlan | null {
  if (!NAME.test(name)) throw new Error(`initiative name ${JSON.stringify(name)} is not kebab-case`);
  const file = `${PLAN_FOLDER}/${name}/${PLAN_NAME}`;
  if (!fs.existsSync(path.join(root, file))) {
    const others = plannedInitiatives(root);
    if (others.length === 0) return null;
    throw new Error(`initiative ${name} has no plan file; there is one for ${others.join(', ')}`);
  }
  const steps = file.split('/').map((_, i, parts) => path.join(root, ...parts.slice(0, i + 1)));
  if (steps.some((step) => fs.lstatSync(step).isSymbolicLink())) throw new Error(`${file} is reached through a symbolic link; not read`);
  const raw = readJsonFile(path.join(root, file), file);
  const bad = planFileError(raw);
  if (bad) throw new Error(`${file}: ${bad}`);
  return { name, file, plan: raw as PlanFile };
}

/** Why a milestone of the plan is not offered (`phase-handle.md` says what to do about each). */
export type SkipReason = 'no-issues' | 'not-in-queue' | 'added-after-start' | 'already-started' | 'no-handover' | 'taken' | 'waits-on' | 'issue-in-other-initiative';
/** A milestone that is not over and not offered; `detail` is the document, issues, holder or milestones the reason is about. */
export type Skipped = { milestone: string; title: string; reason: SkipReason; detail?: string };
/** What a run without `--milestone` prints. */
export type PlanProposal = {
  initiative: string;
  topic: string;
  plan_file: string;
  milestones: InitiativeMilestone[];
  skipped: Skipped[];
  /** Milestones whose every issue is over in the queue while the plan still shows them open: the next pull request of the initiative records them. */
  unrecorded: string[];
};

/**
 * The plan's open milestones as queue milestones with the same ids; each other one is listed with the reason.
 * `issues` adds issues to a milestone. `closed` names issues the queue does not know and the forge shows
 * closed: they join as dropped, and stay so in later runs. An unknown one keeps its milestone out, since it would never finish.
 * A milestone that already started in the queue keeps its issues. Pure.
 */
export function proposeFromPlan(source: InitiativePlan, queue: QueueJson, options: { issues?: ReadonlyMap<string, number[]>; closed?: number[]; at?: string } = {}): PlanProposal {
  const { issues = new Map<string, number[]>(), closed = [], at = new Date().toISOString() } = options;
  const { name, file, plan } = source;
  const current = queue.initiatives?.[name];
  if (current && current.plan_file === undefined) throw new Error(`the queue already has its own initiative ${name}, not taken from a plan file`);
  const byId = new Map(plan.milestones.map((m) => [m.id, m]));
  const unknown = [...issues.keys()].filter((id) => !byId.has(id));
  if (unknown.length) throw new Error(`${file} has no milestone ${unknown.join(', ')}`);

  const entries: Record<string, QueueIssue> = queue.issues ?? {};
  const started = (current?.milestones ?? []).filter((m) => isStarted(m, entries));
  const isRunning = (id: string): boolean => started.some((m) => m.id === id);
  const elsewhere = new Map(Object.entries(queue.initiatives ?? {}).filter(([id]) => id !== name).flatMap(([id, ini]) => ini.milestones.flatMap((m) => m.issues.map((n) => [n, id] as const))));

  const offered = new Map<string, InitiativeMilestone>();
  const skipped: Skipped[] = [];
  const skip = (m: PlanMilestone, reason: SkipReason, detail?: string): void => void skipped.push({ milestone: m.id, title: titleOf(m), reason, ...(detail ? { detail } : {}) });
  for (const m of plan.milestones) {
    if (isOver(m) || isRunning(m.id)) continue;
    // Issues given by hand reach the plan only with the result, so the queue's own list stands in until then.
    const queued = current?.milestones.find((x) => x.id === m.id);
    const planned = m.issues?.length ? m.issues : queued?.issues;
    const members = union(planned, issues.get(m.id) ?? []);
    const knownClosed = (queued?.dropped ?? []).filter((d) => d.reason === 'closed');
    const isClosed = (n: number): boolean => closed.includes(n) || knownClosed.some((d) => d.issue === n);
    const absent = members.filter((n) => !entries[String(n)]);
    const gone = absent.filter(isClosed);
    const missing = absent.filter((n) => !isClosed(n));
    const other = members.find((n) => elsewhere.has(n));
    if (plan.handover === false) skip(m, 'no-handover');
    else if (m.taken_by !== undefined && m.taken_by !== CAMPAIGN) skip(m, 'taken', m.taken_by);
    else if (m.state === 'started' && m.taken_by !== CAMPAIGN) skip(m, 'already-started');
    else if (members.length === gone.length) skip(m, 'no-issues', m.document);
    else if (missing.length) skip(m, 'not-in-queue', refs(missing));
    else if (other !== undefined) skip(m, 'issue-in-other-initiative', `#${other} is in ${elsewhere.get(other)}`);
    else {
      offered.set(m.id, {
        id: m.id,
        issues: members,
        touch_paths: [...new Set(members.flatMap((n) => entries[String(n)]?.touch_paths ?? []))].sort(),
        depends_on: (m.depends_on ?? []).filter((d) => !isOver(byId.get(d))),
        pr: null,
        status: 'pending',
        ...(gone.length ? { dropped: gone.map((issue) => knownClosed.find((d) => d.issue === issue) ?? { issue, reason: 'closed', at }) } : {}),
      });
    }
  }
  for (const m of started) {
    const entry = byId.get(m.id);
    if (!entry || isOver(entry)) continue;
    const added = (entry.issues ?? []).filter((n) => !m.issues.includes(n));
    if (!milestoneHold(source, m.id)) {
      if (added.length) skip(entry, 'added-after-start', refs(added));
    } else if (entry.taken_by !== undefined) skip(entry, 'taken', entry.taken_by);
    else skip(entry, 'already-started');
  }
  // Leaving one milestone out can strand another that waits on it, so repeat until none is.
  for (let changed = true; changed; ) {
    changed = false;
    for (const [id, m] of offered) {
      const stranded = (m.depends_on ?? []).filter((d) => !offered.has(d) && !isRunning(d));
      if (!stranded.length) continue;
      offered.delete(id);
      skip(byId.get(id)!, 'waits-on', stranded.join(', '));
      changed = true;
    }
  }
  return {
    initiative: name,
    topic: plan.title ?? name,
    plan_file: file,
    milestones: [...offered.values()],
    skipped,
    unrecorded: started.filter((m) => !isOver(byId.get(m.id)) && !milestoneHold(source, m.id) && milestoneResult(queue, source, m.id).open.length === 0).map((m) => m.id),
  };
}

/**
 * The queue with the proposal installed as an active initiative linked to its plan file. Started milestones, the
 * brief and the stop rules stay; a pending one the plan no longer offers leaves, and with the last one the
 * initiative, unless that would lose a pause, a brief or stop rules. It is `perpetual` while the plan holds a milestone the queue could not take, because `done` is final. Pure.
 */
export function applyPlan(queue: QueueJson, proposal: PlanProposal): QueueJson {
  const { initiative, topic, plan_file, skipped } = proposal;
  const current: Initiative | undefined = queue.initiatives?.[initiative];
  if (current?.status === 'done' && proposal.milestones.length) throw new Error(`initiative ${initiative} is done; nothing applied. Put the new milestones into the plan file of a new initiative`);
  const kept = (current?.milestones ?? []).filter((m) => isStarted(m, queue.issues ?? {}));
  const ids = new Set([...kept, ...proposal.milestones].map((m) => m.id));
  // A parent that left the plan without ever starting is over: the write guard refuses an id nobody carries.
  const started = kept.map((m) => (m.depends_on ? { ...m, depends_on: m.depends_on.filter((d) => ids.has(d)) } : m));
  const milestones = [...started, ...proposal.milestones];
  if (milestones.length === 0) {
    const kept = [current?.status === 'paused' && 'pause', current?.brief && 'brief', current?.stop_rules && 'stop rules'].filter(Boolean);
    if (kept.length) throw new Error(`the plan offers no milestone, and initiative ${initiative} would lose its ${kept.join(', ')}; nothing applied`);
    const { [initiative]: _gone, ...others } = queue.initiatives ?? {};
    return { ...queue, initiatives: others };
  }
  const status = current?.status === 'paused' || current?.status === 'done' ? current.status : 'active';
  const { perpetual: _derived, ...rest } = current ?? {};
  const next: Initiative = { ...rest, topic, status, plan_file, ...(skipped.length ? { perpetual: true as const } : {}), milestones };
  return { ...queue, initiatives: { ...queue.initiatives, [initiative]: next } };
}

/** What a pull request writes into the plan entry of its milestone, with the issues that are still open. */
export type MilestoneResult = { state: PlanState; issues: number[]; pull_requests: number[]; open: number[] };

/**
 * What the milestone will have delivered once pull request `pr`, which closes `closes`, merges. Judged on
 * each entry's status: the drop log calls a merged issue `closed` too. An issue that moved to another
 * milestone does not count; one another lane or an open pull request still holds is open, and so is one the
 * plan lists for the milestone but the queue never took. Pure.
 */
export function milestoneResult(queue: QueueJson, source: InitiativePlan, milestone: string, pr: number | null = null, closes: number[] = []): MilestoneResult {
  const m = queue.initiatives?.[source.name]?.milestones.find((x) => x.id === milestone);
  if (!m) throw new Error(`unknown initiative or milestone: ${source.name} ${milestone}`);
  const statusOf = (n: number): string => queue.issues?.[String(n)]?.status ?? '';
  const left = (n: number, reason: string): boolean => (m.dropped ?? []).some((d) => d.issue === n && d.reason === reason);
  const members = m.issues.filter((n) => !left(n, 'moved'));
  const shipped = members.filter((n) => closes.includes(n) || statusOf(n) === 'merged');
  const wanted = union(source.plan.milestones.find((x) => x.id === milestone)?.issues, members).filter((n) => !left(n, 'moved'));
  const open = wanted.filter((n) => !shipped.includes(n) && !DONE_STATUSES.includes(statusOf(n)) && !left(n, 'closed'));
  const prs = shipped.map((n) => (closes.includes(n) ? pr : queue.issues?.[String(n)]?.pr)).filter((p): p is number => typeof p === 'number');
  return { state: open.length ? 'started' : shipped.length ? 'done' : 'dropped', issues: shipped, pull_requests: union([], prs), open };
}

/** Why this campaign may not record the milestone, or `null`: the plan no longer has it, or somebody else took, started or finished it. Its own finished one may be recorded again: a second pull request adds its number. */
export function milestoneHold(source: InitiativePlan, milestone: string): string | null {
  const m = source.plan.milestones.find((x) => x.id === milestone);
  if (!m) return `milestone ${milestone} is not in ${source.file}`;
  if (m.taken_by === CAMPAIGN) return null;
  if (m.taken_by !== undefined) return `milestone ${milestone} is taken by ${m.taken_by}`;
  return (m.state ?? 'open') === 'open' ? null : `milestone ${milestone} is ${m.state} in ${source.file}`;
}

/** Why this campaign may not claim the milestone, or `null`: `milestoneHold`, and a milestone that is over, whoever finished it. */
export function claimHold(source: InitiativePlan, milestone: string): string | null {
  const m = source.plan.milestones.find((x) => x.id === milestone);
  return isOver(m) ? `milestone ${milestone} is ${m?.state} in ${source.file}` : milestoneHold(source, milestone);
}

/**
 * Writes one milestone's result into the plan file under `root`, the worktree of the pull request that ships
 * it, and returns the stored state. A milestone that was over stays over, and a second run changes nothing.
 */
export function recordMilestone(root: string, source: InitiativePlan, milestone: string, outcome: MilestoneResult, at: string, notes = ''): PlanState {
  const hold = milestoneHold(source, milestone);
  if (hold) throw new Error(`${hold}; nothing written`);
  const { file, plan } = source;
  const before = plan.milestones.find((m) => m.id === milestone)!;
  const state = isOver(before) ? before.state! : outcome.state;
  const pull_requests = union(before.pull_requests, outcome.pull_requests);
  const result = notes.replace(/\s+/g, ' ').trim() || before.result;
  const after: PlanMilestone = {
    ...before,
    state,
    taken_by: CAMPAIGN,
    issues: union(before.issues, outcome.issues),
    pull_requests,
    ...(state === 'done' || state === 'dropped' ? { finished_at: before.finished_at ?? at, ...(result ? { result } : {}) } : {}),
  };
  if (!Bun.deepEquals(after, before)) {
    // The temporary name holds the process id, so a commit cannot know the path to put a link at.
    writeJsonAtomic(path.join(root, file), { ...plan, milestones: plan.milestones.map((m) => (m.id === milestone ? after : m)) }, { pidScopedTmp: true, cleanupTmpOnError: true });
  }
  return state;
}
