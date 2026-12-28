import { isDeepStrictEqual } from 'node:util';
import { underHold, withoutHold } from './author-trust.ts';
import { ciLimitOf, DONE_STATUSES, withCiLimit, withoutPrReview } from './campaign-status/queue.ts';
import type { QueueIssue } from './campaign-status/types.ts';
import { standingNoteOf } from './pareto-order.ts';
import { unitKeys } from './wave-receipt.ts';
import type { Receipt } from './wave-plan.ts';

// Pure planning for scripts/record-group.ts: an accepted wave receipt plus the parsed queue give the
// candidate queue with `group_id`, `group_lead` and `group_members` on every member of each group
// unit, or a refusal reason. The unit's key names the lead and `members` the whole group.
// A unit whose members changed since an earlier wave dissolves the old group: whoever is not in the unit
// loses the three fields, because the write guard refuses a group its members disagree on.

type State = Record<string, any>;

export type RecordGroupPlan =
  | { ok: false; reason: string }
  | { ok: true; written: boolean; grouped: Array<{ lead: number; members: number[] }>; changed: GroupChange[]; queue: State };
/** A unit that carried another group before: a plan written for `was` no longer fits `members`. */
export type GroupChange = { lead: number; members: number[]; was: number[] };

export type RecordGroupInput = { queue: State; receipt: Receipt; campaignDir: string; now: string };

const GROUP_FIELDS = ['group_id', 'group_lead', 'group_members'] as const;

const withoutGroup = (entry: State): State => {
  const cleared: State = { ...entry };
  for (const key of GROUP_FIELDS) delete cleared[key];
  return cleared;
};

const isLive = (entry: State | undefined): boolean => !DONE_STATUSES.includes(entry?.status) && (entry?.status === 'in-flight' || typeof entry?.pr === 'number' || Boolean(entry?.dispatch));

const ascending = (ids: number[]): number[] => [...new Set(ids)].sort((a, b) => a - b);

export const planRecordGroup = ({ queue, receipt, campaignDir, now }: RecordGroupInput): RecordGroupPlan => {
  const issues: State = queue.issues ?? {};
  const next: State = { ...queue, issues: { ...issues } };
  const grouped: Array<{ lead: number; members: number[] }> = [];
  const changed: GroupChange[] = [];
  const keyed = (id: string, lead: number): boolean => unitKeys(campaignDir, lead, receipt).includes(id);
  const recorded = Object.values(issues).map((e) => e.group_members).filter((g): g is number[] => Array.isArray(g));

  // Dissolve first, all against the queue as it was read, so the order of the units decides nothing.
  for (const unit of receipt.units) {
    const members = ascending(unit.members?.length ? unit.members : [Number(unit.id.slice(unit.id.lastIndexOf('#') + 1))]);
    const lead = members[0];
    const was = ascending(recorded.filter((g) => g.some((n) => members.includes(n)) && !isDeepStrictEqual(g, members)).flat());
    if (!was.length || !keyed(unit.id, lead)) continue;
    const busy = was.find((n) => isLive(issues[String(n)]));
    // A receipt lists the lead of a group at work alone, with no members: that group stays.
    if (busy !== undefined && members.length < 2) continue;
    if (busy !== undefined) return { ok: false, reason: `receipt unit ${unit.id} breaks up a group in flight: #${busy} is in flight or has a pull request` };
    for (const n of was) if (issues[String(n)]) next.issues[String(n)] = withoutGroup(issues[String(n)]);
    changed.push({ lead, members, was });
  }

  let written = changed.length > 0;
  for (const unit of receipt.units) {
    if (!Array.isArray(unit.members)) continue;
    const members = ascending(unit.members);
    if (members.length < 2) continue;
    const lead = members[0];
    if (!keyed(unit.id, lead)) return { ok: false, reason: `receipt unit ${unit.id} is not keyed on its lead #${lead}` };
    const fields = { group_id: `grp-${lead}`, group_lead: lead, group_members: members };
    for (const member of members) {
      const entry = next.issues[String(member)];
      if (!entry) return { ok: false, reason: `receipt unit ${unit.id} names member #${member}, which is not in queue.json` };
      if (entry.group_demoted === true) return { ok: false, reason: `receipt unit ${unit.id} names member #${member}, which was demoted from a group (planDemoteGroup)` };
      if (!Object.entries(fields).every(([key, value]) => isDeepStrictEqual(entry[key], value))) {
        next.issues[String(member)] = { ...entry, ...fields };
        written = true;
      }
    }
    grouped.push({ lead, members });
  }
  return { ok: true, written, grouped, changed, queue: written ? { ...next, refreshed_at: now } : next };
};

export type DemoteGroupPlan =
  | { ok: false; reason: string }
  | { ok: true; written: boolean; demoted: { lead: number; members: number[] }; queue: State };

export type DemoteGroupInput = { queue: State; lead: number; now: string };

const isIssueList = (value: unknown): value is number[] => Array.isArray(value) && value.every((n) => Number.isInteger(n) && n > 0);

type ReadGroup = { ok: false; reason: string } | { ok: true; members: number[] };

/** The members of the group `lead` leads, lowest first; refused when the entries do not agree on it. */
const readGroup = (issues: State, lead: number): ReadGroup => {
  const entry = issues[String(lead)];
  const missing = GROUP_FIELDS.filter((key) => !(key in entry));
  if (missing.length > 0) return { ok: false, reason: `issue #${lead} carries a partial group (no ${missing.join(', ')})` };
  if (!isIssueList(entry.group_members)) return { ok: false, reason: `issue #${lead} has a group_members that is not a list of issue numbers` };
  if (entry.group_lead !== lead) return { ok: false, reason: `issue #${lead} is a member of the group led by #${entry.group_lead}, not its lead` };
  const members = ascending([lead, ...entry.group_members]);
  for (const member of members) {
    const memberEntry = issues[String(member)];
    if (!memberEntry) return { ok: false, reason: `group #${lead} names member #${member}, which is not in queue.json` };
    if (memberEntry.group_lead !== lead) return { ok: false, reason: `group #${lead} names member #${member}, which carries group_lead ${JSON.stringify(memberEntry.group_lead ?? null)}` };
  }
  return { ok: true, members };
};

// Demotes the group led by `lead` to singletons: every member loses its group fields and gains
// `group_demoted: true`, which keeps `proposeGroups` from proposing it again and `planRecordGroup` from
// regrouping it off a stale receipt. An issue that carries no group fields is already a singleton.
export const planDemoteGroup = ({ queue, lead, now }: DemoteGroupInput): DemoteGroupPlan => {
  const issues: State = queue.issues ?? {};
  const entry = issues[String(lead)];
  if (!entry) return { ok: false, reason: `issue #${lead} is not in queue.json` };
  if (!GROUP_FIELDS.some((key) => key in entry)) return { ok: true, written: false, demoted: { lead, members: [] }, queue };
  const group = readGroup(issues, lead);
  if (!group.ok) return group;
  const { members } = group;
  const next: State = { ...queue, issues: { ...issues } };
  for (const member of members) next.issues[String(member)] = { ...withoutGroup(issues[String(member)]), group_demoted: true };
  return { ok: true, written: true, demoted: { lead, members }, queue: { ...next, refreshed_at: now } };
};

/** What an entry says about the shared pull request, its branch and its review: none of it is the member's once it left. */
const SHARED_WORK_FIELDS = ['pr_facts', 'last_review', 'review_iteration', 'rounds_to_lgtm', 'last_ci_fix', 'reviewed_head_shas', 'stacked_on', 'stacked_on_pr', 'parent_branch', 'parent_tip_sha', 'merge_hold'] as const;

export type SplitMemberPlan =
  | { ok: false; reason: string }
  | { ok: true; written: boolean; split: { issue: number; lead: number | null; members: number[] }; queue: State };

/**
 * Takes `member` out of its group: it goes back to `ready` and phase `plan` with no pull request, marked `group_demoted`, and the
 * others keep their group, or are a singleton when one is left. A blocked member stays blocked, with its note: leaving the group answers nothing.
 * Only a stop at the round limit is about the pull request, so the lead takes it over, or another open member when the lead is finished. The lead cannot leave: the branch, the plan and the pull request
 * carry its number. An issue that carries no group writes nothing.
 */
export const planSplitMember = ({ queue, member, now }: { queue: State; member: number; now: string }): SplitMemberPlan => {
  const issues: State = queue.issues ?? {};
  const entry = issues[String(member)];
  if (!entry) return { ok: false, reason: `issue #${member} is not in queue.json` };
  if (!GROUP_FIELDS.some((key) => key in entry)) return { ok: true, written: false, split: { issue: member, lead: null, members: [] }, queue };
  const lead = entry.group_lead;
  if (lead === member) return { ok: false, reason: `issue #${member} leads its group, whose branch, plan and pull request carry its number: fix it there` };
  if (!issues[String(lead)]) return { ok: false, reason: `issue #${member} names the lead #${lead}, which is not in queue.json` };
  const group = readGroup(issues, lead);
  if (!group.ok) return group;
  if (!group.members.includes(member)) return { ok: false, reason: `group #${lead} does not name member #${member}` };
  if (DONE_STATUSES.includes(entry.status)) return { ok: false, reason: `issue #${member} is already ${entry.status}` };
  const busy = group.members.find((n) => issues[String(n)].dispatch);
  if (busy !== undefined) return { ok: false, reason: `a worker is running on #${busy} of the group: wait for its return` };

  const members = group.members.filter((n) => n !== member);
  const next: State = { ...queue, issues: { ...issues }, refreshed_at: now };
  for (const n of members) next.issues[String(n)] = members.length > 1 ? { ...issues[String(n)], group_members: members } : withoutGroup(issues[String(n)]);
  const limit = ciLimitOf(withoutHold(entry as QueueIssue).notes);
  const heir = [lead, ...members].find((n) => !DONE_STATUSES.includes(issues[String(n)].status));
  if (limit && heir !== undefined) {
    next.issues[String(heir)] = underHold(next.issues[String(heir)] as QueueIssue, (holder) => ({ ...holder, status: 'blocked', notes: withCiLimit(limit.note, standingNoteOf(holder)) }));
  }
  next.issues[String(member)] = underHold(withoutGroup(entry) as QueueIssue, (left) => {
    const own: State = withoutPrReview(left);
    for (const key of SHARED_WORK_FIELDS) delete own[key];
    const standing = own.status === 'blocked' ? {} : { status: 'ready', notes: null };
    return { ...own, ...standing, phase: 'plan', pr: null, worktree: null, group_demoted: true };
  });
  return { ok: true, written: true, split: { issue: member, lead, members }, queue: next };
};
