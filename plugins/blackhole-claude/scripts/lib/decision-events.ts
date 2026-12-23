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

function initiativeDrafts(id: string, was: Initiative | undefined, now: Initiative, wasIssues: Record<string, QueueIssue>, issues: Record<string, QueueIssue>): Draft[] {
  const out: Draft[] = [];
  const members = [...new Set(now.milestones.flatMap((m) => m.issues))];
  if (now.status !== was?.status) {
    if (now.status === 'paused') out.push({ initiative_id: id, action: 'pause', reason: now.pause_reason ?? 'no reason recorded', refs: { issues: members } });
    else if (now.status === 'active' && was?.status === 'paused') out.push({ initiative_id: id, action: 'resume', reason: `was paused: ${was.pause_reason}`, actor: 'owner', refs: { issues: members } });
    else if (now.status === 'active') out.push({ initiative_id: id, action: 'activate', reason: now.topic, actor: 'owner', refs: { issues: members } });
    else if (now.status === 'done' && was) out.push({ initiative_id: id, action: 'finish', reason: was.status === 'active' ? 'every milestone is over' : `was ${was.status}`, refs: { issues: members } });
  }
  if (was?.status === 'active' || was?.status === 'paused') {
    // Only a new design changes which issues a milestone lists: a claim or a dropped issue leaves the list as it is.
    const old = (m: { id: string }) => was.milestones.find((x) => x.id === m.id)?.issues;
    const planned = now.milestones.filter((m) => JSON.stringify(old(m)) !== JSON.stringify(m.issues));
    const gone = was.milestones.filter((m) => !now.milestones.some((x) => x.id === m.id));
    const parts = [...planned.map((m) => `${m.id} is ${list(m.issues)}${old(m) ? `, was ${list(old(m)!)}` : ''}`), ...gone.map((m) => `${m.id} is gone (${list(m.issues)})`)];
    if (parts.length) out.push({ initiative_id: id, action: 'replan', reason: `planned again: ${parts.join('; ')}`, refs: { issues: [...new Set([...planned, ...gone].flatMap((m) => [...m.issues, ...(old(m) ?? [])]))] } });
  }
  for (const m of now.milestones) {
    const before = was?.milestones.find((x) => x.id === m.id);
    const starts = m.status === 'in-flight' && before?.status !== 'in-flight';
    const claimedIn = (all: Record<string, QueueIssue>) => (n: number) => all[String(n)]?.initiative === id && all[String(n)]?.milestone_id === m.id;
    const claimed = m.issues.filter((n) => claimedIn(issues)(n) && (starts || !claimedIn(wasIssues)(n)));
    const isNew = (d: { issue: number; reason: string }) => starts || !before?.dropped?.some((x) => x.issue === d.issue && x.reason === d.reason);
    const dropped = (m.dropped ?? []).filter((d) => !claimed.includes(d.issue) && isNew(d));
    const left = dropped.map((d) => `#${d.issue} ${d.reason}`).join(', ');
    if (before?.status === 'in-flight' && m.status === 'pending') out.push({ initiative_id: id, action: 'release', reason: `milestone ${m.id} is free again`, refs: { issues: m.issues, milestone: m.id } });
    if (m.status === 'merged' && before && before.status !== 'merged') out.push({ initiative_id: id, action: 'finish', reason: `milestone ${m.id} merged`, refs: { issues: m.issues, milestone: m.id } });
    if (starts || claimed.length) {
      out.push({ initiative_id: id, action: 'claim', reason: `milestone ${m.id} ${starts ? 'starts' : 'takes more issues'}${left && `; left out: ${left}`}`, refs: { issues: claimed, milestone: m.id } });
    } else if (before && (left || (m.status === 'closed' && before.status !== 'closed'))) {
      const closed = m.status === 'closed' && before.status !== 'closed' ? (m.drain ? 'closed, no pull request blocks it any more' : 'closed, no issue left') : '';
      out.push({ initiative_id: id, action: 'replan', reason: `milestone ${m.id}: ${[left && `left: ${left}`, closed].filter(Boolean).join('; ')}`, refs: { issues: dropped.map((d) => d.issue), milestone: m.id } });
    }
  }
  return out;
}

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

/** The decisions that turned `before` into `after`. Pure. An issue first seen in `after` was ingested, which decides nothing. */
export function decisionEvents(before: QueueJson, after: QueueJson, at: string, account: string): DecisionEvent[] {
  const was = before.issues ?? {};
  const now = after.issues ?? {};
  const drafts: Draft[] = Object.entries(after.initiatives ?? {}).flatMap(([id, ini]) => initiativeDrafts(id, before.initiatives?.[id], ini, was, now));

  const units = new Units();
  for (const [key, e] of Object.entries(now)) {
    const n = Number(key);
    const old = was[key];
    if (!old || !Number.isInteger(n)) continue;
    const initiative_id = e.initiative ?? null;
    const unit = e.group_id ?? key;
    if (e.status === 'in-flight' && old.status === 'ready' && !initiative_id) units.add(`claim ${unit}`, n, { initiative_id, action: 'claim', reason: `starts at ${e.phase ?? 'handle'}` });
    // An over-budget group is demoted whole; when its lead stays, `planSplitMember` took this one out of the shared pull request.
    const demoted = e.group_demoted === true && old.group_demoted !== true;
    const split = demoted && old.group_lead !== undefined && now[String(old.group_lead)]?.group_demoted !== true;
    if (demoted) units.add(`demote ${split ? key : (old.group_id ?? key)}`, n, { initiative_id, action: 'demote', reason: split ? `split out of the group of #${old.group_lead}; planned alone from now on` : 'the planned group is over budget; planned alone from now on' });
    const [from, to] = [old.pareto?.priority, e.pareto?.priority];
    if (from !== undefined && to !== undefined && from !== to) units.add(`priority ${key}`, n, { initiative_id, action: 'reprioritize', reason: `priority ${from} → ${to}` });
    const landed = landedPr(e);
    if (landed && landed !== landedPr(old)) units.add(`merge ${landed}`, n, { initiative_id, action: 'merge', reason: `pull request #${landed} merged, issue still open`, refs: { pr: landed } });
    if (e.status === 'merged' && old.status !== 'merged' && !(e.pr && e.pr === landedPr(old))) units.add(`merge ${e.pr ?? key}`, n, { initiative_id, action: 'merge', reason: e.pr ? `pull request #${e.pr} merged` : 'closed by a merged pull request', refs: e.pr ? { pr: e.pr } : {} });
    // The sync clears `pr` of an open issue only when that pull request closed unmerged; a hold may already have replaced its note.
    const closed = closedPr(e) ?? (!split && typeof old.pr === 'number' && e.pr === null && old.pr !== landedPr(old) && !DONE_STATUSES.includes(e.status ?? '') ? old.pr : undefined);
    if (closed && closed !== closedPr(old)) units.add(`closed ${closed}`, n, { initiative_id, action: 'pr-closed', reason: `pull request #${closed} closed unmerged`, refs: { pr: closed } });
    const stamp = old.dispatch;
    if (stamp && e.dispatch?.at !== stamp.at) {
      const seconds = Math.max(0, Math.round((Date.parse(at) - Date.parse(stamp.at)) / 1000));
      if (Number.isFinite(seconds)) units.add(`run ${old.group_id ?? key} ${stamp.at} ${stamp.role} ${stamp.step}`, n, { initiative_id: old.initiative ?? initiative_id, action: 'run', reason: `${stamp.role} run ended (${stamp.step})`, refs: { started: stamp.at, seconds } });
    }
  }
  drafts.push(...units.drafts());

  const order = after.user_queue_order ?? [];
  // Pins of finished issues are swept away by scripts; only what is left of the old order tells whether the owner changed it.
  const open = (n: number): boolean => now[String(n)] !== undefined && !DONE_STATUSES.includes(now[String(n)].status ?? '');
  const previous = before.user_queue_order ?? [];
  if (JSON.stringify(order) !== JSON.stringify(previous) && JSON.stringify(order) !== JSON.stringify(previous.filter((n) => order.includes(n) || open(n)))) {
    drafts.push({ initiative_id: null, action: 'reprioritize', reason: order.length ? `owner order: ${list(order)}` : 'owner order cleared', actor: 'owner', refs: { issues: order } });
  }
  return drafts.map(({ initiative_id, action, reason, actor, refs }) => ({ ts: at, initiative_id, action, reason, actor: actor ?? account, refs }));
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
