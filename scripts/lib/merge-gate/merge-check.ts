import type { CiVerdict, TargetHealthPolicy } from './ci-verdict.ts';
import type { PrReadiness } from './pr-readiness.ts';
import type { ReviewMark } from './review-comment.ts';
import { classifyPr } from './merge-train-transitions.ts';
import { DEFAULT_STUCK_AFTER_MINUTES, type TrainClass } from './merge-train-schema.ts';
import { targetHealthBlock, type TargetBlock } from './merge-train-target.ts';

// Whether one pull request can merge now, from the same reads and rules as a merge-train step, plus a
// recorded review of exactly this head. Read-only: the deps hold no write. A failed read is a reason.

export type MergeCheckDeps = {
  now: () => Date;
  readiness: (repo: string, pr: number) => PrReadiness;
  targetHealth: (repo: string, branch: string) => CiVerdict;
  targetHealthPolicy?: TargetHealthPolicy;
  /** The checks of the PR head judged with the required checks of the config, which `readiness` does not know. */
  headChecks: (repo: string, sha: string) => CiVerdict;
  /** The newest review mark on the pull request; throws when its comments cannot be read. */
  review: (repo: string, pr: number) => ReviewMark | null;
  pendingLabel: string;
};

export type MergeCheck = {
  pr: number;
  head_sha: string;
  mergeable: boolean;
  class: TrainClass;
  reasons: string[];
  target: { branch: string; state: 'green' | 'allowed' | TargetBlock['state'] };
  review: ReviewMark | null;
  not_checked: readonly string[];
};

/** Conditions of `phase-loop.md` § Merge protocol this command does not read; a caller still owes them. */
export const NOT_CHECKED = [
  'overlap with older open pull requests (stack-parent.ts, stack-check.ts)',
  'pipeline verdict (ai-review labels)',
  'pull request head equals the local head',
  'promoted review artifact (check-review-artifact.ts)',
  'project build command',
  'legacy commit statuses',
  'merge risk (merge-risk.ts)',
  'open BLOCK findings in the ledger',
  'findings closed by their author (check-review-independence.ts)',
  'issue link in the pull request body',
  'another pull request that closes the same issue',
  'target branch changes to the same files since the merge base',
  'attribution lines',
  'claim of another lane',
  'stacked children and native stack',
  'open main-red issue',
  'queue holds and staged artifacts',
] as const;

const attempt = <T>(read: () => T): T | Error => {
  try {
    return read();
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
};

const reviewReason = (review: ReviewMark | null | Error, head: string): string | null => {
  if (review instanceof Error) return `review unreadable: ${review.message}`;
  if (review === null) return 'no recorded review';
  if (review.head_sha !== head) return `review is of ${review.head_sha.slice(0, 9)}, not of the head`;
  return review.status === 'approved' ? null : `review: ${review.status}`;
};

const headReason = (checks: CiVerdict | Error): string | null => {
  if (checks instanceof Error) return `head checks unreadable: ${checks.message}`;
  if (checks.verdict === 'green') return null;
  return `head checks ${checks.verdict}: ${(checks.verdict === 'red' ? checks.failing : checks.pending).join(', ') || 'no check ran'}`;
};

export const checkMerge = ({ repo, pr, targetBranch }: { repo: string; pr: number; targetBranch: string }, deps: MergeCheckDeps): MergeCheck => {
  const readiness = deps.readiness(repo, pr);
  const verdict = classifyPr(
    readiness,
    { gate_absent_since: null },
    { gated: readiness.labels.includes(deps.pendingLabel), now: deps.now(), stuckAfterMinutes: DEFAULT_STUCK_AFTER_MINUTES, targetBranch },
  );
  const head = readiness.head_sha === '' ? null : attempt(() => deps.headChecks(repo, readiness.head_sha));
  const health = attempt(() => deps.targetHealth(repo, targetBranch));
  const held = targetHealthBlock(targetBranch, health, deps.targetHealthPolicy ?? 'strict');
  const review = attempt(() => deps.review(repo, pr));
  // `classifyPr` names one problem and lets some through as ready, such as a stale owner approval, so the raw reasons count too.
  const reasons = [...new Set([
    ...(verdict.class === 'ready' ? [] : [verdict.reason]),
    ...readiness.blocking_reasons,
    ...[head === null ? null : headReason(head)].filter((r) => r !== null),
    ...(held === null ? [] : [held.reason]),
    ...[reviewReason(review, readiness.head_sha)].filter((r) => r !== null),
  ])];
  return {
    pr,
    head_sha: readiness.head_sha,
    mergeable: reasons.length === 0,
    class: verdict.class,
    reasons,
    target: { branch: targetBranch, state: held?.state ?? ((health as CiVerdict).verdict === 'green' ? 'green' : 'allowed') },
    review: review instanceof Error ? null : review,
    not_checked: NOT_CHECKED,
  };
};
