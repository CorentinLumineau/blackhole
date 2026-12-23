// Stack lifecycle decisions that sit above the git mechanics in `stack-merge.ts`: which merge
// method a parent gets, and whether an open PR must be restacked because it newly overlaps an
// older one. Pure functions; the prose half is `merge-gate.md` § 4, § 7, `merge-risk.md` and
// `phase-loop.md` Step 0.4.

import type { PrLanding } from './forge-adapter/pr-landing.ts';
import type { RepoMergeSettings } from './forge-adapter/types.ts';
import type { OpenPrSnapshot } from './open-pr-snapshot.ts';
import type { ForgeParentState } from './stack-merge.ts';
import { pickParent, type ConflictVerdict, type PickParentResult } from './stack-overlap.ts';

// ---- D2: merge method of a parent ----

export type { RepoMergeSettings };

export type MergeMethod = 'merge' | 'squash' | 'rebase';

export type MergeMethodChoice = { method: MergeMethod; flag: `--${MergeMethod}`; reason: string };

const choice = (method: MergeMethod, reason: string): MergeMethodChoice => ({ method, flag: `--${method}`, reason });

/**
 * A parent with open stacked children is merged with a merge commit when the repo allows one: the
 * child then already contains the parent's tip and needs a retarget only. Every other PR keeps the
 * squash default of `merge-risk.md`. Unreadable settings fall back to squash, the only method
 * every repo this campaign has met accepts, and say so.
 */
export const parentMergeMethod = (input: { hasOpenChildren: boolean; settings: RepoMergeSettings | null }): MergeMethodChoice => {
  const { hasOpenChildren, settings } = input;
  if (settings === null) return choice('squash', 'merge settings unreadable; squash is the default');
  const mergeCommit = settings.allow_merge_commit ?? settings.allow_merge_commits;
  const squash = settings.allow_squash_merge;
  const rebase = settings.allow_rebase_merge ?? settings.allow_rebase;
  if (hasOpenChildren && mergeCommit === true) {
    return choice('merge', 'open stacked children and the repo allows merge commits: the child keeps the parent tip, so no replay is needed');
  }
  if (squash !== false) {
    return choice(
      'squash',
      hasOpenChildren
        ? 'open stacked children but the repo allows no merge commit: squash, and the child recovery of merge-gate.md § 7 is mandatory'
        : 'no open stacked children: squash',
    );
  }
  if (mergeCommit === true) return choice('merge', 'the repo does not allow squash merges');
  if (rebase === true) return choice('rebase', 'the repo allows only rebase merges');
  return choice('squash', 'the repo reports no allowed merge method; squash is the default');
};

// ---- re-check at PR open, after a push, at turn start and before merge ----

export type RecheckDecision =
  | { action: 'none' }
  /** The PR newly overlaps an older open PR: merge that PR's branch into ours and retarget. */
  | { action: 'restack'; parent: number; parentBranch: string; alsoOverlaps: number[] }
  /** The PR is on an open parent and overlaps PRs of other chains: its base stays. */
  | { action: 'keep'; parent: number; parentBranch: string; alsoOverlaps: number[] }
  | { action: 'defer'; reason: string }
  | { action: 'hold'; reason: string }
  /** The check could not run. Never read as "no overlap". */
  | { action: 'unknown'; reason: string };

export type RecheckOptions = {
  conflicts: (me: { number: number; headSha: string }, other: { number: number; headSha: string }) => ConflictVerdict;
  /** True for a head branch the campaign owns and may push to. */
  isOwned: (headRefName: string) => boolean;
  /** True in the repo that owns the build (`ownsBuildOutput`). */
  buildOutput?: boolean;
};

/** The snapshot without PRs younger than `me`: a younger PR stacks on ours, ours never moves for it. */
export const olderOnly = (me: number, snapshot: OpenPrSnapshot): OpenPrSnapshot =>
  snapshot.status === 'ok' ? { ...snapshot, prs: snapshot.prs.filter((p) => p.number <= me) } : snapshot;

const toDecision = (result: PickParentResult): RecheckDecision => {
  switch (result.kind) {
    case 'none':
      return { action: 'none' };
    case 'stack':
      return { action: 'restack', parent: result.parent, parentBranch: result.parentBranch, alsoOverlaps: result.alsoOverlaps };
    case 'keep':
      return { action: 'keep', parent: result.parent, parentBranch: result.parentBranch, alsoOverlaps: result.alsoOverlaps };
    case 'defer':
      return {
        action: 'defer',
        reason: result.reason === 'native-stack' ? `native stack parent #${result.parent} is not a supported stack member` : `stack depth cap reached under #${result.parent}`,
      };
    case 'unstackable':
      return { action: 'hold', reason: `unstackable-parent:${result.reason}:#${result.parent}` };
    case 'unknown':
      return { action: 'unknown', reason: result.reason };
  }
};

/**
 * What a campaign PR must do after a re-check. Only an owned PR is ever moved, and only for an
 * older overlapping PR that is not already in its chain; `pickParent` says when a stacked PR stays put.
 */
export const recheckStack = (meNumber: number, snapshot: OpenPrSnapshot, opts: RecheckOptions): RecheckDecision => {
  if (snapshot.status !== 'ok') return { action: 'unknown', reason: snapshot.reason };
  const me = snapshot.prs.find((p) => p.number === meNumber);
  if (!me) return { action: 'unknown', reason: `PR #${meNumber} is not in the open-PR snapshot` };
  if (!opts.isOwned(me.headRefName)) return { action: 'none' };
  return toDecision(pickParent(meNumber, olderOnly(meNumber, snapshot), { conflicts: (a, b) => opts.conflicts(a, b), buildOutput: opts.buildOutput }));
};

/** Changed files of each queue issue's open PR, read from the snapshot; a PR whose files are unknown stays out. */
export const snapshotParentFiles = (
  issues: Record<string, { pr?: number | null }>,
  snapshot: OpenPrSnapshot,
): Record<string, string[]> => {
  if (snapshot.status !== 'ok') return {};
  const byPr = new Map(snapshot.prs.map((p) => [p.number, p.files]));
  const out: Record<string, string[]> = {};
  for (const [id, issue] of Object.entries(issues)) {
    const files = issue.pr == null ? null : byPr.get(issue.pr);
    if (files) out[id] = files;
  }
  return out;
};

// ---- Has the parent landed? (merge-gate.md § 7) ----

/** The forge's landing in the vocabulary `classifyParentLanding` already reads; never a second one. */
export const forgeParentState = (landing: PrLanding): ForgeParentState => {
  if (landing.state === 'folded-into') {
    return { state: 'closed', merged: false, foldedInto: landing.foldedIntoPr ?? null };
  }
  return {
    state: landing.state === 'open' ? 'open' : 'closed',
    merged: landing.state === 'merged',
  };
};

export type ParentLandedReport = {
  parentPr: number;
  state: PrLanding['state'];
  landed: boolean;
  mergedAt: string | null;
  mergeCommitSha: string | null;
  foldedIntoPr?: number | null;
};

/** Exit codes: 0 merged, 1 open, 4 closed unmerged, 5 folded into top PR (not yet landed), 3 unreadable (never read as open). */
export const parentLandedReport = (parentPr: number, landing: PrLanding | null): { report: ParentLandedReport | null; exit: number } => {
  if (landing === null) return { report: null, exit: 3 };
  const exit = landing.state === 'merged' ? 0 : landing.state === 'open' ? 1 : landing.state === 'folded-into' ? 5 : 4;
  const report: ParentLandedReport = {
    parentPr,
    state: landing.state,
    landed: landing.state === 'merged',
    mergedAt: landing.mergedAt,
    mergeCommitSha: landing.mergeCommitSha,
    ...(landing.state === 'folded-into' && landing.foldedIntoPr != null ? { foldedIntoPr: landing.foldedIntoPr } : {}),
  };
  return { report, exit };
};
