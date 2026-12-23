import { DONE_STATUSES } from './campaign-status/queue.ts';
import type { Initiative, QueueIssue } from './campaign-status/types.ts';
import { parseCampaignWorkerBranch } from './campaign-branch.ts';
import { CLAIM_RENEW_MS, holderName, releaseClaims, renewClaims, standingOf, type ClaimHolder, type ClaimRecord, type ClaimStore, type ClaimTip } from './claim-ref.ts';
import type { ClaimGuard } from './forge-adapter/types.ts';
import { LANE_LABEL_PREFIX, ownLanes } from './lane.ts';

// What the claim refs mean for the older signs of ownership (labels, issue branches) and for the queue. `claim-ref.ts`
// decides who holds an issue; nothing here takes a claim.

/** The lanes whose leftovers on an issue belong to whoever holds it now: the holder's own, and the one its claim came from. */
const inheritedLanes = (before: ClaimRecord, me: ClaimHolder): Set<string> => new Set([...ownLanes(null), me.lane, before.lane]);

/**
 * The claim guard of an issue whose ref this campaign now holds. `before` is the record it had: with one, the branch and the
 * label of the earlier holder are work to continue, not a rival. Without one they may be a session that knows no claim ref.
 */
export function guardAfterClaim<T extends Pick<ClaimGuard, 'branches' | 'lapsedLanes'>>(guard: T, before: ClaimRecord | null, me: ClaimHolder): T {
  if (!before) return guard;
  const lanes = inheritedLanes(before, me);
  return { ...guard, branches: (guard.branches ?? []).filter((b) => !lanes.has(parseCampaignWorkerBranch(b.ref)?.lane ?? '')), ...(before.lane === me.lane ? {} : { lapsedLanes: [before.lane] }) };
}

/** Whether `branch` is work of an earlier holder of `issue` that whoever holds it now continues. */
export const isInheritedBranch = (branch: string, issue: number, before: ClaimRecord | undefined, me: ClaimHolder): boolean => {
  const parsed = parseCampaignWorkerBranch(branch);
  return before !== undefined && parsed !== null && parsed.issue === issue && inheritedLanes(before, me).has(parsed.lane);
};

/**
 * What the refs say per queue key: who else holds the issue, the other lane whose claim on it ended, and every issue with a
 * claim nobody else holds. `takenOver`: of the held ones, those `me` held before, with when the holder got the claim.
 * `shared`: the queue travels between holders, so its entries must read the same for each of them: who holds an issue is
 * taken from the refs when it is asked, never written into an entry, and another holder's worker stays as it is.
 */
export type ClaimView = { held: Record<string, string>; lapsed: Record<string, string>; takeable: ReadonlySet<string>; takenOver: Record<string, string>; shared: boolean };

export function claimView(tips: Map<number, ClaimTip>, me: ClaimHolder, now: number): ClaimView {
  const takeable = new Set<string>();
  const view: ClaimView = { held: {}, lapsed: {}, takeable, takenOver: {}, shared: me.shared === true };
  for (const [issue, { record }] of tips) {
    const standing = standingOf(record, me, now);
    if (standing === 'held') {
      view.held[issue] = `${LANE_LABEL_PREFIX}${holderName(record)}`;
      if (record.since && record.replaced?.includes(me.holder)) view.takenOver[issue] = record.since;
      continue;
    }
    takeable.add(String(issue));
    if (record.lane !== me.lane) view.lapsed[issue] = record.lane;
  }
  return view;
}

/**
 * Renews the own claims with work behind them (a worker, a pull request, a milestone in flight) and frees those of finished
 * issues. A claim with no work behind it is left to expire, so another holder can take the issue.
 */
export function tendClaims(store: ClaimStore, tips: Map<number, ClaimTip>, queue: { issues: Record<string, QueueIssue>; initiatives?: Record<string, Initiative> }, me: ClaimHolder, now: number): { renewed: number[]; freed: number[] } {
  const inMilestone = (e: QueueIssue): boolean => queue.initiatives?.[e.initiative ?? '']?.milestones.some((m) => m.id === e.milestone_id && m.status === 'in-flight') === true;
  const live: number[] = [];
  const over: number[] = [];
  for (const [issue, { record }] of tips) {
    const entry = queue.issues[String(issue)];
    if (!entry || record.state !== 'held' || standingOf(record, me, now) !== 'mine') continue;
    if (DONE_STATUSES.includes(entry.status ?? '')) over.push(issue);
    else if (entry.status === 'in-flight' || entry.dispatch || typeof entry.pr === 'number' || inMilestone(entry)) live.push(issue);
  }
  return { renewed: renewClaims(store, live, me, now, CLAIM_RENEW_MS, tips), freed: releaseClaims(store, over, me, now, tips) };
}
