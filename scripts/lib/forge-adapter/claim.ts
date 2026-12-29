import { isClaimStale, laneLabel, laneOfLabel, ownLanes, LANE_LABEL_PREFIX, DEFAULT_CLAIM_LEASE_HOURS } from '../lane.ts';
import { parseCampaignWorkerBranch } from '../campaign-branch.ts';
import { closedIssues } from '../campaign-status/merged.ts';
import { isOutsidePr, withAssociations } from '../author-trust.ts';
import type { ClaimGuard, ClaimLease, ClaimResult, ForgeAdapter, ForgeAuthor, ForgePr, ReleaseResult } from './types.ts';

// The one claim and release flow behind every backend's `claim`/`release` (ADR-054 C4), the way
// `dependencies.ts` holds the dependency flow: a backend supplies its channel, this module decides.

export type ClaimSnapshot = { state: 'OPEN' | 'CLOSED'; labels: string[]; assignees: string[]; updatedAt?: string | null };

export interface ClaimOps {
  read(issue: number): Promise<ClaimSnapshot>;
  /** Latest update time among open PRs closing the issue; null when none. `trusted` is `ClaimGuard.trusted`. Read only when a foreign claim exists. */
  prActivity(issue: number, trusted?: ReadonlySet<string>): Promise<string | null>;
  /** Creates the label when the forge needs it to exist before use. */
  ensureLabel(label: string): Promise<void>;
  labelAdd(issue: number, label: string): Promise<void>;
  labelRemove(issue: number, label: string): Promise<void>;
  assign(issue: number, user: string, current: string[]): Promise<void>;
  unassign(issue: number, user: string, current: string[]): Promise<void>;
}

const closesIssue = (p: ForgePr, issue: number): boolean => p.state === 'OPEN' && closedIssues(p.body ?? '').includes(issue);

/** Latest `updatedAt` among the open PRs whose body closes `issue`; an outside one (`isOutsidePr`) holds nothing. */
export const latestClosingPrActivity = (prs: ForgePr[], issue: number, trusted?: ReadonlySet<string>): string | null => {
  const times = prs
    .filter((p) => p.updatedAt && closesIssue(p, issue) && !isOutsidePr(p, trusted))
    .map((p) => p.updatedAt as string)
    .filter((t) => !Number.isNaN(Date.parse(t)));
  return times.length ? times.reduce((a, b) => (Date.parse(a) >= Date.parse(b) ? a : b)) : null;
};

/** `latestClosingPrActivity` where the PR rows do not state the author's association: it is read for the fork PRs that close the issue. */
export const readClosingPrActivity = async (prs: ForgePr[], issue: number, lookup: (author: ForgeAuthor) => Promise<string>, trusted: ReadonlySet<string> = new Set()): Promise<string | null> => {
  const closing = prs.filter((p) => closesIssue(p, issue));
  const forks = await withAssociations(closing.filter((p) => p.headRepoIsFork), lookup, trusted, () => {});
  return latestClosingPrActivity([...closing.filter((p) => !p.headRepoIsFork), ...forks], issue, trusted);
};

// With no lane (probe mode), the caller's `extraOwn` is the whole own set; the legacy pair applies only when neither is given.
const foreignLabels = (labels: string[], lane: string | null, extraOwn?: readonly string[]): string[] => {
  const base = lane === null && extraOwn?.length ? [] : [...ownLanes(lane)];
  const own = new Set([...base, ...(extraOwn ?? [])]);
  return labels.filter((l) => {
    const named = laneOfLabel(l);
    return named !== null && !own.has(named);
  });
};

/**
 * The remote `<lane>/issue-<N>[-slug]` branch of `issue` with a commit inside the lease, other than
 * `ownBranch`: someone is working it. An unreadable date reads as recent, like an untimed claim.
 */
export const recentIssueBranch = (
  branches: NonNullable<ClaimGuard['branches']>,
  issue: number,
  a: { now: number; leaseHours: number; ownBranch?: string | null },
): string | null => {
  for (const { ref, committedAt } of branches) {
    const parsed = parseCampaignWorkerBranch(ref);
    if (parsed?.issue !== issue) continue;
    const name = ref.replace(/^refs\/heads\//, '').replace(/^origin\//, '');
    if (name === a.ownBranch) continue;
    if (!isClaimStale({ updatedAt: committedAt, now: a.now, leaseHours: a.leaseHours })) return name;
  }
  return null;
};

export async function claimIssue(ops: ClaimOps, issue: number, lane: string, user: string, lease?: ClaimLease): Promise<ClaimResult> {
  const snap = await ops.read(issue);
  if (snap.state === 'CLOSED') return { verdict: 'CLOSED' };
  const guard = lease?.guard;
  const waiting = guard?.holdLabels?.find((l) => snap.labels.includes(l));
  if (waiting !== undefined) return { verdict: 'HELD', held_by: `label:${waiting}` };
  const probeOnly = guard?.probeOnly === true;
  const own = laneLabel(lane);
  const hasOwn = !probeOnly && snap.labels.includes(own);
  const assigned = user === '' || snap.assignees.includes(user);
  const foreign = guard?.adopted === true ? [] : foreignLabels(snap.labels, probeOnly ? null : lane, guard?.ownLanes);
  const now = lease?.now ?? Date.now();
  const leaseHours = lease?.leaseHours ?? DEFAULT_CLAIM_LEASE_HOURS;

  // Only `in-progress:*` leases; `agent:*` is another tool's statement and always holds.
  let stale: string[] = [];
  if (foreign.length > 0) {
    const activityAt = foreign.some((l) => l.startsWith(LANE_LABEL_PREFIX)) ? await ops.prActivity(issue, guard?.trusted) : null;
    stale = foreign.filter((l) => l.startsWith(LANE_LABEL_PREFIX) && (guard?.lapsedLanes?.includes(laneOfLabel(l) as string) || isClaimStale({ updatedAt: snap.updatedAt, activityAt, now, leaseHours })));
    const live = foreign.filter((l) => !stale.includes(l));
    if (live.length > 0) return { verdict: 'HELD', held_by: laneOfLabel(live[0]) as string };
  }
  // An open linked PR means the issue is already taken, even with no claim label, unless it is the entry's own.
  if (guard?.hasOwnPr !== true) {
    const activityAt = await ops.prActivity(issue, guard?.trusted);
    if (activityAt !== null) return { verdict: 'HELD', held_by: 'open-pr' };
  }
  // An entry that links its own PR (or adopted one) works that PR's branch, whatever the local worktree shows.
  const branch = guard?.hasOwnPr === true || guard?.adopted === true ? null : recentIssueBranch(guard?.branches ?? [], issue, { now, leaseHours, ownBranch: guard?.ownBranch });
  if (branch !== null) return { verdict: 'HELD', held_by: `branch:${branch}` };
  if (probeOnly) return { verdict: 'CLEAR' };
  if (hasOwn && assigned && stale.length === 0) return { verdict: 'ALREADY-OWN' };

  if (!hasOwn) await ops.ensureLabel(own);
  if (stale.length > 0) for (const l of stale) await ops.labelRemove(issue, l);
  if (!hasOwn) await ops.labelAdd(issue, own);
  if (!assigned) await ops.assign(issue, user, snap.assignees);

  // Race: another lane may have labelled the issue meanwhile. Both claimants apply the same rule,
  // so exactly one survives: the lexicographically greater lane rolls back.
  const after = await ops.read(issue);
  const ignored = new Set(guard?.adopted === true ? snap.labels : stale);
  const rival = foreignLabels(after.labels, lane, guard?.ownLanes)
    .filter((l) => !ignored.has(l))
    .map((l) => laneOfLabel(l) as string)
    .sort()[0];
  if (rival !== undefined && lane > rival) {
    await ops.labelRemove(issue, own);
    if (!assigned && after.assignees.includes(user)) await ops.unassign(issue, user, after.assignees);
    return { verdict: 'HELD', held_by: rival };
  }
  return { verdict: stale.length > 0 ? 'RECLAIMED' : 'CLAIMED' };
}

/**
 * The authenticated login for a claim or release, or `''` when a GitHub App installation token
 * cannot read `GET /user` (HTTP 403 "Resource not accessible by integration"). The lane label is
 * the claim, so an empty login skips only assignment and unassignment; any other failure propagates.
 */
export async function claimUser(adapter: Pick<ForgeAdapter, 'viewerLogin'>): Promise<string> {
  try {
    return await adapter.viewerLogin();
  } catch (err) {
    if (/Resource not accessible by integration/i.test(String(err))) return '';
    throw err;
  }
}

export async function releaseIssue(ops: ClaimOps, issue: number, lane: string, user: string): Promise<ReleaseResult> {
  const snap = await ops.read(issue);
  const own = laneLabel(lane);
  if (!snap.labels.includes(own)) return { verdict: 'NOT-HELD' };
  await ops.labelRemove(issue, own);
  if (user !== '' && snap.assignees.includes(user)) await ops.unassign(issue, user, snap.assignees);
  return { verdict: 'RELEASED' };
}
