import { createHash } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { readJsonl } from './fs.ts';
import { DONE_STATUSES } from './campaign-status/queue.ts';
import type { Initiative, QueueIssue, QueueJson } from './campaign-status/types.ts';
import type { Refusal } from './lifecycle.ts';
import { accountKey } from './worker-slots.ts';

// `.blackhole/decisions.jsonl`: what the campaign decided on its own, and why, one JSON line each, only ever appended.
// The lines are read off the difference between two versions of queue.json, so whichever script or agent makes
// a change, the one write guard they all pass logs it.

export const DECISIONS_LOG = 'decisions.jsonl';

export const DECISION_ACTIONS = ['activate', 'claim', 'pause', 'resume', 'replan', 'demote', 'reprioritize', 'merge', 'pr-closed', 'run', 'refuse', 'release', 'finish'] as const;
export type DecisionAction = (typeof DECISION_ACTIONS)[number];

export type DecisionEvent = {
  ts: string;
  /** null for work outside every initiative. */
  initiative_id: string | null;
  action: DecisionAction;
  reason: string;
  /** `owner`, else the account whose session wrote the change (`accountKey`). */
  actor: string;
  /** `started` and `seconds` belong to a `run`: one worker, from its dispatch stamp to the triage that cleared it. */
  refs: { issues: number[]; pr?: number; milestone?: string; started?: string; seconds?: number };
  /** Fingerprint of the queue version the decision was taken on (`logQueueDecisions`). */
  base?: string;
};

type Draft = Omit<DecisionEvent, 'ts' | 'actor' | 'base'> & { actor?: string };

const notedPr = (note: RegExp) => (e: QueueIssue): number | undefined => Number(note.exec(e.notes ?? '')?.[1]) || undefined;
const closedPr = notedPr(/\bpr-closed-unmerged #(\d+)/);
/** A merged pull request that leaves its issue open. */
const landedPr = notedPr(/\blinked-pr-landed #(\d+)/);
const list = (ns: number[]): string => ns.map((n) => `#${n}`).join(', ');

type Milestone = Initiative['milestones'][number];
type DroppedIssue = NonNullable<Milestone['dropped']>[number];
type IssueTransition = { key: string; issue: number; old: QueueIssue; now: QueueIssue; allNow: Record<string, QueueIssue>; initiative_id: string | null; at: string };

function activeStatusDraft(id: string, was: Initiative | undefined, now: Initiative, issues: number[]): Draft {
  if (was?.status === 'paused') return { initiative_id: id, action: 'resume', reason: `was paused: ${was.pause_reason}`, actor: 'owner', refs: { issues } };
  return { initiative_id: id, action: 'activate', reason: now.topic, actor: 'owner', refs: { issues } };
}

function initiativeStatusDrafts(id: string, was: Initiative | undefined, now: Initiative): Draft[] {
  if (now.status === was?.status) return [];
  const issues = [...new Set(now.milestones.flatMap((m) => m.issues))];
  if (now.status === 'paused') return [{ initiative_id: id, action: 'pause', reason: now.pause_reason ?? 'no reason recorded', refs: { issues } }];
  if (now.status === 'active') return [activeStatusDraft(id, was, now, issues)];
  if (now.status === 'done' && was) {
    return [{ initiative_id: id, action: 'finish', reason: was.status === 'active' ? 'every milestone is over' : `was ${was.status}`, refs: { issues } }];
  }
  return [];
}

function initiativeReplanDrafts(id: string, was: Initiative | undefined, now: Initiative): Draft[] {
  if (was?.status !== 'active' && was?.status !== 'paused') return [];
  // Only a design or an extension changes which issues a milestone lists: a claim or a dropped issue leaves the list as it is.
  const oldIssues = (m: { id: string }) => was.milestones.find((x) => x.id === m.id)?.issues;
  const planned = now.milestones.filter((m) => JSON.stringify(oldIssues(m)) !== JSON.stringify(m.issues));
  const gone = was.milestones.filter((m) => !now.milestones.some((x) => x.id === m.id));
  const parts = [
    ...planned.map((m) => `${m.id} is ${list(m.issues)}${oldIssues(m) ? `, was ${list(oldIssues(m)!)}` : ''}`),
    ...gone.map((m) => `${m.id} is gone (${list(m.issues)})`),
  ];
  if (!parts.length) return [];
  const issues = [...new Set([...planned, ...gone].flatMap((m) => [...m.issues, ...(oldIssues(m) ?? [])]))];
  return [{ initiative_id: id, action: 'replan', reason: `planned again: ${parts.join('; ')}`, refs: { issues } }];
}

const isClaimedInMilestone = (all: Record<string, QueueIssue>, id: string, milestoneId: string, issue: number): boolean =>
  all[String(issue)]?.initiative === id && all[String(issue)]?.milestone_id === milestoneId;

const newlyClaimedIssues = (id: string, m: Milestone, starts: boolean, wasIssues: Record<string, QueueIssue>, issues: Record<string, QueueIssue>): number[] =>
  m.issues.filter((n) => isClaimedInMilestone(issues, id, m.id, n) && (starts || !isClaimedInMilestone(wasIssues, id, m.id, n)));

const isPreviouslyDropped = (before: Milestone | undefined, d: DroppedIssue): boolean =>
  before?.dropped?.some((x) => x.issue === d.issue && x.reason === d.reason) ?? false;

const newlyDroppedIssues = (m: Milestone, before: Milestone | undefined, starts: boolean, claimed: number[]): DroppedIssue[] =>
  (m.dropped ?? []).filter((d) => !claimed.includes(d.issue) && (starts || !isPreviouslyDropped(before, d)));

function milestoneCloseReason(m: Milestone, before: Milestone): string {
  if (m.status !== 'closed' || before.status === 'closed') return '';
  return m.drain ? 'closed, no pull request blocks it any more' : 'closed, no issue left';
}

function milestoneClaimDraft(id: string, m: Milestone, starts: boolean, claimed: number[], left: string): Draft {
  const verb = starts ? 'starts' : 'takes more issues';
  return { initiative_id: id, action: 'claim', reason: `milestone ${m.id} ${verb}${left ? `; left out: ${left}` : ''}`, refs: { issues: claimed, milestone: m.id } };
}

function milestoneActivityDraft(id: string, m: Milestone, before: Milestone | undefined, starts: boolean, claimed: number[], dropped: DroppedIssue[]): Draft | null {
  const left = dropped.map((d) => `#${d.issue} ${d.reason}`).join(', ');
  if (starts || claimed.length) return milestoneClaimDraft(id, m, starts, claimed, left);
  if (!before) return null;
  const closed = milestoneCloseReason(m, before);
  if (!left && !closed) return null;
  const details = [left && `left: ${left}`, closed].filter(Boolean).join('; ');
  return { initiative_id: id, action: 'replan', reason: `milestone ${m.id}: ${details}`, refs: { issues: dropped.map((d) => d.issue), milestone: m.id } };
}

function singleMilestoneDrafts(id: string, m: Milestone, before: Milestone | undefined, wasIssues: Record<string, QueueIssue>, issues: Record<string, QueueIssue>): Draft[] {
  const out: Draft[] = [];
  const starts = m.status === 'in-flight' && before?.status !== 'in-flight';
  const claimed = newlyClaimedIssues(id, m, starts, wasIssues, issues);
  const dropped = newlyDroppedIssues(m, before, starts, claimed);
  if (before?.status === 'in-flight' && m.status === 'pending') out.push({ initiative_id: id, action: 'release', reason: `milestone ${m.id} is free again`, refs: { issues: m.issues, milestone: m.id } });
  if (before && m.status === 'merged' && before.status !== 'merged') out.push({ initiative_id: id, action: 'finish', reason: `milestone ${m.id} merged`, refs: { issues: m.issues, milestone: m.id } });
  const activity = milestoneActivityDraft(id, m, before, starts, claimed, dropped);
  if (activity) out.push(activity);
  return out;
}

const milestoneDrafts = (id: string, was: Initiative | undefined, now: Initiative, wasIssues: Record<string, QueueIssue>, issues: Record<string, QueueIssue>): Draft[] =>
  now.milestones.flatMap((m) => singleMilestoneDrafts(id, m, was?.milestones.find((x) => x.id === m.id), wasIssues, issues));

const initiativeDrafts = (id: string, was: Initiative | undefined, now: Initiative, wasIssues: Record<string, QueueIssue>, issues: Record<string, QueueIssue>): Draft[] =>
  [...initiativeStatusDrafts(id, was, now), ...initiativeReplanDrafts(id, was, now), ...milestoneDrafts(id, was, now, wasIssues, issues)];

/** What happened to one unit of work: issues that share the pull request or the worker give one event, not one each. */
class Units {
  private readonly byKey = new Map<string, Draft>();
  add(key: string, issue: number, draft: Omit<Draft, 'refs'> & { refs?: Omit<Draft['refs'], 'issues'> }): void {
    const known = this.byKey.get(key);
    if (known) known.refs.issues.push(issue);
    else this.byKey.set(key, { ...draft, refs: { issues: [issue], ...draft.refs } });
  }
  drafts = (): Draft[] => [...this.byKey.values()];
}

function recordClaim(units: Units, t: IssueTransition): void {
  if (t.now.status !== 'in-flight' || t.old.status !== 'ready' || t.initiative_id) return;
  units.add(`claim ${t.now.group_id ?? t.key}`, t.issue, { initiative_id: t.initiative_id, action: 'claim', reason: `starts at ${t.now.phase ?? 'handle'}` });
}

function isSplitDemotion(t: IssueTransition): boolean {
  const demoted = t.now.group_demoted === true && t.old.group_demoted !== true;
  return demoted && t.old.group_lead !== undefined && t.allNow[String(t.old.group_lead)]?.group_demoted !== true;
}

function recordDemote(units: Units, t: IssueTransition, split: boolean): void {
  if (t.now.group_demoted !== true || t.old.group_demoted === true) return;
  const groupKey = split ? t.key : (t.old.group_id ?? t.key);
  const reason = split ? `split out of the group of #${t.old.group_lead}; planned alone from now on` : 'the planned group is over budget; planned alone from now on';
  units.add(`demote ${groupKey}`, t.issue, { initiative_id: t.initiative_id, action: 'demote', reason });
}

function recordReprioritize(units: Units, t: IssueTransition): void {
  const [from, to] = [t.old.pareto?.priority, t.now.pareto?.priority];
  if (from === undefined || to === undefined || from === to) return;
  units.add(`priority ${t.key}`, t.issue, { initiative_id: t.initiative_id, action: 'reprioritize', reason: `priority ${from} → ${to}` });
}

function recordLandedPrMerge(units: Units, t: IssueTransition): void {
  const landed = landedPr(t.now);
  if (!landed || landed === landedPr(t.old)) return;
  units.add(`merge ${landed}`, t.issue, { initiative_id: t.initiative_id, action: 'merge', reason: `pull request #${landed} merged, issue still open`, refs: { pr: landed } });
}

function recordStatusMerge(units: Units, t: IssueTransition): void {
  if (t.now.status !== 'merged' || t.old.status === 'merged') return;
  const pr = t.now.pr;
  if (pr && pr === landedPr(t.old)) return;
  const reason = pr ? `pull request #${pr} merged` : 'closed by a merged pull request';
  units.add(`merge ${pr ?? t.key}`, t.issue, { initiative_id: t.initiative_id, action: 'merge', reason, refs: pr ? { pr } : {} });
}

function clearedOpenPr(t: IssueTransition, split: boolean): number | undefined {
  if (split || typeof t.old.pr !== 'number' || t.now.pr !== null) return undefined;
  if (t.old.pr === landedPr(t.old) || DONE_STATUSES.includes(t.now.status ?? '')) return undefined;
  return t.old.pr;
}

function recordPrClosed(units: Units, t: IssueTransition, split: boolean): void {
  // The sync clears `pr` of an open issue only when that pull request closed unmerged; a hold may already have replaced its note.
  const closed = closedPr(t.now) ?? clearedOpenPr(t, split);
  if (!closed || closed === closedPr(t.old)) return;
  units.add(`closed ${closed}`, t.issue, { initiative_id: t.initiative_id, action: 'pr-closed', reason: `pull request #${closed} closed unmerged`, refs: { pr: closed } });
}

function recordDispatchRun(units: Units, t: IssueTransition): void {
  const stamp = t.old.dispatch;
  if (!stamp || t.now.dispatch?.at === stamp.at) return;
  const seconds = Math.max(0, Math.round((Date.parse(t.at) - Date.parse(stamp.at)) / 1000));
  if (!Number.isFinite(seconds)) return;
  units.add(`run ${t.old.group_id ?? t.key} ${stamp.at} ${stamp.role} ${stamp.step}`, t.issue, {
    initiative_id: t.old.initiative ?? t.initiative_id,
    action: 'run',
    reason: `${stamp.role} run ended (${stamp.step})`,
    refs: { started: stamp.at, seconds },
  });
}

function recordIssueTransitions(units: Units, t: IssueTransition): void {
  recordClaim(units, t);
  // An over-budget group is demoted whole; when its lead stays, `planSplitMember` took this one out of the shared pull request.
  const split = isSplitDemotion(t);
  recordDemote(units, t, split);
  recordReprioritize(units, t);
  recordLandedPrMerge(units, t);
  recordStatusMerge(units, t);
  recordPrClosed(units, t, split);
  recordDispatchRun(units, t);
}

const isOpenIssue = (now: Record<string, QueueIssue>, n: number): boolean =>
  now[String(n)] !== undefined && !DONE_STATUSES.includes(now[String(n)].status ?? '');

function userQueueOrderDrafts(before: QueueJson, after: QueueJson, now: Record<string, QueueIssue>): Draft[] {
  const order = after.user_queue_order ?? [];
  const previous = before.user_queue_order ?? [];
  // Pins of finished issues are swept away by scripts; only what is left of the old order tells whether the owner changed it.
  const kept = previous.filter((n) => order.includes(n) || isOpenIssue(now, n));
  if (JSON.stringify(order) === JSON.stringify(previous) || JSON.stringify(order) === JSON.stringify(kept)) return [];
  const reason = order.length ? `owner order: ${list(order)}` : 'owner order cleared';
  return [{ initiative_id: null, action: 'reprioritize', reason, actor: 'owner', refs: { issues: order } }];
}

const toDecisionEvent = (at: string, account: string) => ({ initiative_id, action, reason, actor, refs }: Draft): DecisionEvent =>
  ({ ts: at, initiative_id, action, reason, actor: actor ?? account, refs });

/** The decisions that turned `before` into `after`. Pure. An issue first seen in `after` was ingested, which decides nothing. */
export function decisionEvents(before: QueueJson, after: QueueJson, at: string, account: string): DecisionEvent[] {
  const was = before.issues ?? {};
  const now = after.issues ?? {};
  const drafts: Draft[] = Object.entries(after.initiatives ?? {}).flatMap(([id, ini]) => initiativeDrafts(id, before.initiatives?.[id], ini, was, now));
  const units = new Units();
  for (const [key, entry] of Object.entries(now)) {
    const issue = Number(key);
    const old = was[key];
    if (!old || !Number.isInteger(issue)) continue;
    recordIssueTransitions(units, { key, issue, old, now: entry, allNow: now, initiative_id: entry.initiative ?? null, at });
  }
  drafts.push(...units.drafts(), ...userQueueOrderDrafts(before, after, now));
  return drafts.map(toDecisionEvent(at, account));
}

const isEvent = (v: unknown): v is DecisionEvent => {
  const e = v as Partial<DecisionEvent> | null;
  return (
    typeof e === 'object' && e !== null && typeof e.ts === 'string' && !Number.isNaN(Date.parse(e.ts)) && (e.initiative_id === null || typeof e.initiative_id === 'string') &&
    DECISION_ACTIONS.includes(e.action as DecisionAction) && typeof e.reason === 'string' && Array.isArray(e.refs?.issues)
  );
};

/** Every readable line of the log, oldest first; none when there is no log. */
export const readDecisionEvents = (campaignDir: string): DecisionEvent[] => readJsonl(path.join(campaignDir, DECISIONS_LOG), isEvent);

const identity = ({ initiative_id, action, reason, base, refs: { seconds: _seconds, ...refs } }: DecisionEvent): string => JSON.stringify([initiative_id, action, reason, base, refs]);

/** Appends `events` on lines of their own, after a line a crash cut short. */
function appendEvents(campaignDir: string, events: DecisionEvent[]): void {
  const file = path.join(campaignDir, DECISIONS_LOG);
  const torn = fs.existsSync(file) && !/(^|\n)$/.test(fs.readFileSync(file, 'utf-8').slice(-1));
  fs.appendFileSync(file, `${torn ? '\n' : ''}${events.map((e) => `${JSON.stringify(e)}\n`).join('')}`);
}

/** Appends the moves the write guard refused. Like the decisions, a failure to log is reported on stderr and costs nothing else. */
export function logRefusals(campaignDir: string, refusals: Refusal[], now: Date = new Date()): void {
  try {
    const initiativeOf = (r: Refusal): string | null => (r.machine === 'initiative' || r.machine === 'milestone' ? r.id.split('/')[0] : null);
    appendEvents(campaignDir, refusals.map((r) => ({ ts: now.toISOString(), initiative_id: initiativeOf(r), action: 'refuse', reason: r.reason, actor: accountKey(), refs: { issues: r.issues } })));
  } catch (error) {
    console.error(`decisions.jsonl: not logged: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/**
 * Appends the decisions between two queue versions. A caller that only validates a write may do so twice before it installs: the
 * same decision taken on the same version (`base`) is logged once, while one taken again later starts from another version. The
 * log never costs the write: a failure is reported on stderr.
 */
export function logQueueDecisions(campaignDir: string, before: QueueJson, after: QueueJson, now: Date = new Date()): void {
  try {
    const base = createHash('sha256').update(JSON.stringify(before)).digest('hex').slice(0, 12);
    const events = decisionEvents(before, after, now.toISOString(), accountKey()).map((e) => ({ ...e, base }));
    if (!events.length) return;
    const logged = new Set(readDecisionEvents(campaignDir).filter((e) => e.base === base).map(identity));
    const fresh = events.filter((e) => !logged.has(identity(e)));
    if (!fresh.length) return;
    appendEvents(campaignDir, fresh);
  } catch (error) {
    console.error(`decisions.jsonl: not logged: ${error instanceof Error ? error.message : String(error)}`);
  }
}
