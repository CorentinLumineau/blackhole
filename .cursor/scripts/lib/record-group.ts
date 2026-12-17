import { isDeepStrictEqual } from 'node:util';
import { unitKeys } from './wave-receipt.ts';
import type { Receipt } from './wave-plan.ts';

// Pure planning for scripts/record-group.ts: an accepted wave receipt plus the parsed queue give the
// candidate queue with `group_id`, `group_lead` and `group_members` on every member of each group
// unit, or a refusal reason. The unit's key names the lead and `members` the whole group.

type State = Record<string, any>;

export type RecordGroupPlan =
  | { ok: false; reason: string }
  | { ok: true; written: boolean; grouped: Array<{ lead: number; members: number[] }>; queue: State };

export type RecordGroupInput = { queue: State; receipt: Receipt; campaignDir: string; now: string };

export const planRecordGroup = ({ queue, receipt, campaignDir, now }: RecordGroupInput): RecordGroupPlan => {
  const next: State = { ...queue, issues: { ...(queue.issues ?? {}) } };
  const grouped: Array<{ lead: number; members: number[] }> = [];
  let written = false;
  for (const unit of receipt.units) {
    if (!Array.isArray(unit.members) || unit.members.length < 2) continue;
    const members = [...new Set(unit.members)].sort((a, b) => a - b);
    const lead = members[0];
    if (!unitKeys(campaignDir, lead, receipt).includes(unit.id)) return { ok: false, reason: `receipt unit ${unit.id} is not keyed on its lead #${lead}` };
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
  return { ok: true, written, grouped, queue: written ? { ...next, refreshed_at: now } : next };
};

export type DemoteGroupPlan =
  | { ok: false; reason: string }
  | { ok: true; written: boolean; demoted: { lead: number; members: number[] }; queue: State };

export type DemoteGroupInput = { queue: State; lead: number; now: string };

const GROUP_FIELDS = ['group_id', 'group_lead', 'group_members'] as const;

const isIssueList = (value: unknown): value is number[] => Array.isArray(value) && value.every((n) => Number.isInteger(n) && n > 0);

// Demotes the group led by `lead` to singletons: every member loses its group fields and gains
// `group_demoted: true`, which keeps `proposeGroups` from proposing it again and `planRecordGroup` from
// regrouping it off a stale receipt. An issue that carries no group fields is already a singleton.
export const planDemoteGroup = ({ queue, lead, now }: DemoteGroupInput): DemoteGroupPlan => {
  const issues: State = queue.issues ?? {};
  const entry = issues[String(lead)];
  if (!entry) return { ok: false, reason: `issue #${lead} is not in queue.json` };
  if (!GROUP_FIELDS.some((key) => key in entry)) return { ok: true, written: false, demoted: { lead, members: [] }, queue };
  const missing = GROUP_FIELDS.filter((key) => !(key in entry));
  if (missing.length > 0) return { ok: false, reason: `issue #${lead} carries a partial group (no ${missing.join(', ')})` };
  if (!isIssueList(entry.group_members)) return { ok: false, reason: `issue #${lead} has a group_members that is not a list of issue numbers` };
  if (entry.group_lead !== lead) return { ok: false, reason: `issue #${lead} is a member of the group led by #${entry.group_lead}, not its lead` };
  const members = [...new Set([lead, ...entry.group_members])].sort((a, b) => a - b);
  const next: State = { ...queue, issues: { ...issues } };
  for (const member of members) {
    const memberEntry = issues[String(member)];
    if (!memberEntry) return { ok: false, reason: `group #${lead} names member #${member}, which is not in queue.json` };
    if (member !== lead && memberEntry.group_lead !== lead) {
      return { ok: false, reason: `group #${lead} names member #${member}, which carries group_lead ${JSON.stringify(memberEntry.group_lead ?? null)}` };
    }
    const cleared: State = { ...memberEntry, group_demoted: true };
    for (const key of GROUP_FIELDS) delete cleared[key];
    next.issues[String(member)] = cleared;
  }
  return { ok: true, written: true, demoted: { lead, members }, queue: { ...next, refreshed_at: now } };
};
