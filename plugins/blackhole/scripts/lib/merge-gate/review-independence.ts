import { isCarryTargetAllowed } from '../carry-target-allowlist.ts';
import type { LedgerFinding } from '../promote-review-artifact.ts';
import { isAncestor, realGit } from '../stack-merge.ts';

/**
 * Reviewer agent types that can run git against the PR checkout. A reviewer without git access
 * cannot verify a finding's closure, so its pass is no basis for a merge. The orchestrator passes
 * the type it spawned; a reviewer never reports its own.
 */
export const GIT_CAPABLE_REVIEWER_AGENTS: readonly string[] = ['reviewer', 'blackhole:reviewer'];

/** Ledger statuses by which a finding's author answered it instead of fixing it. */
const AUTHOR_RULING_STATUSES: readonly string[] = ['wrong', 'intentional', 'not-worth'];

/** `BLOCK` and `WARN` are blackhole's two tiers for "MEDIUM or higher". */
const CLOSURE_GATED_SEVERITIES: readonly string[] = ['BLOCK', 'WARN'];

export function isGitCapableReviewer(agentType: string | undefined): boolean {
  return agentType !== undefined && GIT_CAPABLE_REVIEWER_AGENTS.includes(agentType);
}

/**
 * Rows for `prNumber` at BLOCK or WARN that the author closed by ruling and that no independent
 * reviewer re-checked at `headSha`: the latest `recheck` entry must come from a git-capable
 * reviewer, name the current head, and not be `not_fixed`.
 */
export function findAuthorClosedWithoutRecheck(
  findings: LedgerFinding[],
  prNumber: number,
  headSha: string,
): LedgerFinding[] {
  return findings.filter((f) => {
    if (f.pr_ref !== prNumber) return false;
    if (!CLOSURE_GATED_SEVERITIES.includes(f.severity)) return false;
    if (!AUTHOR_RULING_STATUSES.includes(f.status)) return false;
    const latest = f.recheck?.[f.recheck.length - 1];
    const independent =
      latest !== undefined &&
      latest.verdict !== 'not_fixed' &&
      isGitCapableReviewer(latest.reviewer_agent) &&
      latest.head === headSha;
    return !independent;
  });
}

/**
 * Why a recheck at `reviewedHead` does not carry to `head` (`null` when it does): `head` must
 * descend from it and differ only at paths the carry step may write. Anything git cannot answer
 * is a reason.
 */
export function promotionGap(repoRoot: string, reviewedHead: string, head: string): string | null {
  if (!isAncestor(repoRoot, reviewedHead, head)) return `${reviewedHead} is not an ancestor of ${head}`;
  const diff = realGit(repoRoot, ['diff', '--name-only', '--no-renames', '-z', reviewedHead, head]);
  if (!diff.ok) return `git diff ${reviewedHead} ${head} failed: ${diff.stderr.trim()}`;
  const other = diff.stdout.split('\0').filter((p) => p !== '' && !isCarryTargetAllowed(p, undefined, repoRoot));
  return other.length === 0 ? null : `changed since ${reviewedHead}: ${other.join(', ')}`;
}
