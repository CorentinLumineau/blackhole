import * as fs from 'fs';
import * as path from 'path';
import { DONE_STATUSES } from './campaign-status/queue.ts';
import type { Initiative, QueueIssue } from './campaign-status/types.ts';
import { branchNamesIssue } from './claim-release.ts';
import type { ClaimLease, ClaimResult } from './forge-adapter/types.ts';
import { DEFAULT_CLAIM_LEASE_HOURS, ownLanes } from './lane.ts';
import { landedPlan } from './stage-document.ts';
import { applyMilestoneDrops, droppedSets, movedAway, openParents, type MilestoneDropReason } from './wave-group.ts';

// Just-in-time claim of one initiative milestone (ADR-085 § Claim timing): when its plan starts, each listed
// issue is re-checked and labelled through the lane claim flow; one that left is dropped and the drop logged.

export const DEFAULT_INITIATIVE_LANE = 'claude';

/** Claim/release lane for an initiative milestone: explicit/configured host lane, else `claude` (matches `agent_claim.py`'s `blackhole/` mapping). */
export const resolveInitiativeLane = (hostLane?: string | null): string => hostLane || DEFAULT_INITIATIVE_LANE;

type Issues = Record<string, QueueIssue>;
export type ClaimDeps = {
  claim: (issue: number, lane: string, user: string, lease?: ClaimLease) => Promise<ClaimResult>;
  /** Names of the remote heads; throws when they cannot be read, so an unverifiable check labels nothing. */
  remoteBranches: () => Promise<string[]>;
};
export type ClaimOutcome = { claimed: number[]; dropped: Array<{ issue: number; reason: MilestoneDropReason }>; unsynced: number[] };
export type ClaimArgs = { issues: Issues; initiatives: Record<string, Initiative>; initiative: string; milestone: string; user: string; hostLane?: string | null };

/** Re-checks and claims the milestone's issues in listed order; throws when the milestone is not eligible to plan now. */
export async function claimMilestone(deps: ClaimDeps, args: ClaimArgs): Promise<ClaimOutcome> {
  const { issues, initiative, milestone, user } = args;
  const ini = args.initiatives[initiative];
  const m = ini?.milestones.find((x) => x.id === milestone);
  if (!ini || !m) throw new Error(`unknown initiative or milestone: ${initiative} ${milestone}`);
  if (ini.status !== 'active') throw new Error(`initiative ${initiative} is ${ini.status}, not active`);
  if (m.status !== 'pending' && m.status !== 'in-flight') throw new Error(`milestone ${milestone} is ${m.status}`);
  const parents = openParents(initiative, ini, m, issues);
  if (parents.length) throw new Error(`milestone ${milestone} waits on ${parents.join(', ')}`);

  const { permanent, held } = droppedSets(m.dropped);
  const claimLane = resolveInitiativeLane(args.hostLane);
  const lease: ClaimLease = { leaseHours: DEFAULT_CLAIM_LEASE_HOURS, guard: { ownLanes: [...ownLanes(args.hostLane)] } };
  const out: ClaimOutcome = { claimed: [], dropped: [], unsynced: [] };
  let heads: string[] | undefined;
  for (const n of m.issues) {
    const entry = issues[String(n)];
    if (permanent.has(n)) continue;
    if (!entry) out.unsynced.push(n);
    else if (DONE_STATUSES.includes(entry.status)) out.dropped.push({ issue: n, reason: 'closed' });
    else if (movedAway(entry, initiative, milestone)) out.dropped.push({ issue: n, reason: 'moved' });
    else {
      heads ??= (await deps.remoteBranches()).filter((b) => !b.startsWith(`initiative/${initiative}-`));
      if (heads.some((b) => branchNamesIssue(b, n))) {
        if (!held.has(n)) out.dropped.push({ issue: n, reason: 'claimed-elsewhere' });
        continue;
      }
      const { verdict } = await deps.claim(n, claimLane, user, lease);
      if (verdict === 'HELD') {
        if (!held.has(n)) out.dropped.push({ issue: n, reason: 'claimed-elsewhere' });
      } else if (verdict === 'CLOSED') out.dropped.push({ issue: n, reason: 'closed' });
      else out.claimed.push(n);
    }
  }
  return out;
}

/** The queue sections after a claim: claimed entries tagged, the milestone `in-flight`, each drop logged with `at`. Pure. */
export function applyClaim(args: Pick<ClaimArgs, 'issues' | 'initiatives' | 'initiative' | 'milestone'>, outcome: ClaimOutcome, at: string): { issues: Issues; initiatives: Record<string, Initiative> } {
  const { initiative, milestone } = args;
  const issues = { ...args.issues };
  for (const n of outcome.claimed) issues[String(n)] = { ...issues[String(n)], initiative, milestone_id: milestone };
  const flown = structuredClone(args.initiatives);
  const m = flown[initiative].milestones.find((x) => x.id === milestone);
  if (m && outcome.claimed.length) {
    if (m.status === 'pending') m.status = 'in-flight';
    if (m.dropped?.length) {
      const claimed = new Set(outcome.claimed);
      const remaining = m.dropped.filter((d) => !(d.reason === 'claimed-elsewhere' && claimed.has(d.issue)));
      if (remaining.length) m.dropped = remaining;
      else delete m.dropped;
    }
  }
  const drops = outcome.dropped.map((d) => ({ initiative, milestone, ...d }));
  return { issues, initiatives: applyMilestoneDrops(flown, drops, at, issues) };
}

/** The earlier plan, design note and staged manifest of `issue` that exist in the campaign dir, else its plan under `documentation/plans/`, for the milestone planner to read. */
export function reusableArtifacts(campaignDir: string, issue: number): string[] {
  const working = [`plans/issue-${issue}.md`, `plans/issue-${issue}-design.md`, `staged/${issue}/manifest.json`].map((p) => path.join(campaignDir, p)).filter((p) => fs.existsSync(p));
  const landed = working.length ? null : landedPlan(path.dirname(campaignDir), issue);
  return landed ? [landed] : working;
}
