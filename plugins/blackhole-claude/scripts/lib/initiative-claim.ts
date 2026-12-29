import * as fs from 'fs';
import * as path from 'path';
import { awaitsAcceptance } from './author-trust.ts';
import { DEFAULT_OWNER_GATE_LABEL, waitReason } from './campaign-status/blocked-classes.ts';
import { DONE_STATUSES } from './campaign-status/queue.ts';
import type { Initiative, QueueIssue } from './campaign-status/types.ts';
import { branchNamesIssue } from './claim-release.ts';
import { standingOf, type AcquireOutcome, type ClaimHolder } from './claim-ref.ts';
import { guardAfterClaim, isInheritedBranch } from './claim-sync.ts';
import type { ClaimLease, ClaimResult } from './forge-adapter/types.ts';
import { DEFAULT_CLAIM_LEASE_HOURS, ownLanes } from './lane.ts';
import { hasOwnerHold } from './pareto-order.ts';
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
  /** Whether another session's live claim marker holds the issue (`lib/claim-marker.ts`); throws when that cannot be read. */
  heldByMarker?: (issue: number) => Promise<boolean>;
  /** The claim refs of the campaign; absent when there are none to take. */
  refs?: { me: ClaimHolder; acquire: (issues: number[]) => AcquireOutcome; release: (issues: number[]) => void };
  /** Whether the issue waits for the owner by what the forge says now (`waitsOnForge`); without it the queue entry alone decides. */
  waits?: (issue: number, entry: QueueIssue) => Promise<boolean>;
};
export type ClaimOutcome = {
  claimed: number[];
  dropped: Array<{ issue: number; reason: MilestoneDropReason }>;
  unsynced: number[];
  /** Listed issues that wait for the owner to accept them: not claimed, and still part of the milestone. */
  unaccepted?: number[];
  /** Listed issues that wait for the owner otherwise (`hasOwnerHold`, an owner wait of a blocked entry, or a hold label on the forge): not claimed now, and still part of the milestone. A claim taken earlier is kept. */
  held?: number[];
  warning?: string;
};
export type ClaimArgs = { issues: Issues; initiatives: Record<string, Initiative>; initiative: string; milestone: string; user: string; hostLane?: string | null; trusted?: ReadonlySet<string>; holdLabels?: readonly string[]; ownerGateLabel?: string; judged?: Issues };

/**
 * `judged` is the view the owner hold is read from (the queue with the answered owner decisions applied); everything
 * else reads and writes `issues`.
 *
 * Re-checks and claims the milestone's issues; throws when the milestone is not eligible to plan now. The claim refs of every
 * issue nobody else holds are won in one write, so two campaigns never share a milestone issue by issue. Labels follow.
 */
export async function claimMilestone(deps: ClaimDeps, args: ClaimArgs): Promise<ClaimOutcome> {
  const { issues, initiative, milestone, user } = args;
  const ini = args.initiatives[initiative];
  const m = ini?.milestones.find((x) => x.id === milestone);
  if (!ini || !m) throw new Error(`unknown initiative or milestone: ${initiative} ${milestone}`);
  if (ini.status !== 'active') throw new Error(`initiative ${initiative} is ${ini.status}, not active`);
  if (m.status !== 'pending' && m.status !== 'in-flight') throw new Error(`milestone ${milestone} is ${m.status}`);
  const parents = openParents(initiative, ini, m, issues);
  if (parents.length) throw new Error(`milestone ${milestone} waits on ${parents.join(', ')}`);

  const { permanent, held: heldElsewhere } = droppedSets(m.dropped);
  const holdLabels = args.holdLabels ?? [];
  const blockedHoldLabels = [...new Set([...holdLabels, args.ownerGateLabel ?? DEFAULT_OWNER_GATE_LABEL])];
  // Someone already works it: a hold that arrived since does not take it back.
  const isWorked = ({ status, dispatch, pr }: QueueIssue): boolean => status === 'in-flight' || dispatch !== undefined || typeof pr === 'number';
  const waitsForOwner = (view: QueueIssue): boolean => hasOwnerHold(view, holdLabels) || (view.status === 'blocked' && waitReason(view, issues, blockedHoldLabels).owner);
  const claimLane = resolveInitiativeLane(args.hostLane);
  const lease: ClaimLease = { leaseHours: DEFAULT_CLAIM_LEASE_HOURS, guard: { ownLanes: [...ownLanes(args.hostLane)], ...(args.trusted?.size ? { trusted: args.trusted } : {}) } };
  const out: ClaimOutcome = { claimed: [], dropped: [], unsynced: [] };
  const open: number[] = [];
  for (const n of m.issues) {
    const entry = issues[String(n)];
    if (permanent.has(n)) continue;
    if (!entry) out.unsynced.push(n);
    else if (DONE_STATUSES.includes(entry.status ?? '')) out.dropped.push({ issue: n, reason: 'closed' });
    else if (movedAway(entry, initiative, milestone)) out.dropped.push({ issue: n, reason: 'moved' });
    else if (awaitsAcceptance(entry) || (await deps.waits?.(n, entry))) (out.unaccepted ??= []).push(n);
    else if (!isWorked(entry) && waitsForOwner(args.judged?.[String(n)] ?? entry)) (out.held ??= []).push(n);
    else open.push(n);
  }
  if (!open.length) return out;
  const heads = (await deps.remoteBranches()).filter((b) => !b.startsWith(`initiative/${initiative}-`));
  const marked = new Set<number>();
  for (const n of open) if (await deps.heldByMarker?.(n)) marked.add(n);
  const refs = deps.refs?.acquire(open.filter((n) => !marked.has(n)));
  if (refs?.refused) out.warning = `the forge took no claim ref (${refs.refused}); only the labels protect these issues`;
  const claimOne = async (n: number): Promise<MilestoneDropReason | 'held' | null> => {
    if (marked.has(n) || refs?.lost.some((l) => l.issue === n)) return 'claimed-elsewhere';
    const before = refs?.before.get(n);
    if (heads.some((b) => branchNamesIssue(b, n) && !(deps.refs && isInheritedBranch(b, n, before, deps.refs.me)))) return 'claimed-elsewhere';
    const guard = deps.refs ? guardAfterClaim(lease.guard ?? {}, before ?? null, deps.refs.me) : lease.guard;
    const guardHolds = issues[String(n)].status === 'blocked' ? blockedHoldLabels : holdLabels;
    const { verdict, held_by } = await deps.claim(n, claimLane, user, { ...lease, guard: isWorked(issues[String(n)]) ? guard : { ...guard, holdLabels: guardHolds } });
    if (held_by?.startsWith('label:')) return 'held';
    return verdict === 'HELD' ? 'claimed-elsewhere' : verdict === 'CLOSED' ? 'closed' : null;
  };
  try {
    for (const n of open) {
      const reason = await claimOne(n);
      if (reason === null) out.claimed.push(n);
      else if (reason === 'held') (out.held ??= []).push(n);
      else if (reason !== 'claimed-elsewhere' || !heldElsewhere.has(n)) out.dropped.push({ issue: n, reason });
    }
  } finally {
    // A hold takes back no claim: the ref of a held issue that was ours before stays ours.
    const wasOurs = (n: number): boolean => deps.refs !== undefined && standingOf(refs?.before.get(n) ?? null, deps.refs.me, Date.now()) === 'mine';
    const unused = refs?.won.filter((n) => !out.claimed.includes(n) && !isWorked(issues[String(n)]) && !(out.held?.includes(n) && wasOurs(n))) ?? [];
    if (unused.length) deps.refs?.release(unused);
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
