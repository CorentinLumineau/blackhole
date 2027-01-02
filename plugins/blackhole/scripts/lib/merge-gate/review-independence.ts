import { isCarryTargetAllowed } from '../carry-target-allowlist.ts';
import type { LedgerFinding } from '../promote-review-artifact.ts';
import { isAncestor, realGit } from '../stack-merge.ts';
import { normalizeSeverity, normalizeStatus } from '../worker-json/constants.ts';

/**
 * Reviewer agent types that can run git against the PR checkout. A reviewer without git access
 * cannot verify a finding's closure, so its pass is no basis for a merge. The orchestrator passes
 * the type it spawned; a reviewer never reports its own.
 */
export const GIT_CAPABLE_REVIEWER_AGENTS: readonly string[] = ['reviewer', 'blackhole:reviewer'];

/** Ledger statuses by which a finding's author answered it instead of fixing it. */
const AUTHOR_RULING_STATUSES: readonly string[] = ['wrong', 'intentional', 'not-worth'];

export function isGitCapableReviewer(agentType: string | undefined): boolean {
  return agentType !== undefined && GIT_CAPABLE_REVIEWER_AGENTS.includes(agentType);
}

/**
 * Rows for `prNumber` (or any issue in `issues`) above INFO that the author closed by ruling and
 * that no independent reviewer re-checked at `headSha`: the latest `recheck` entry must come from
 * a git-capable reviewer, name the current head, and not be `not_fixed`.
 */
export function findAuthorClosedWithoutRecheck(
  findings: LedgerFinding[],
  prNumber: number,
  headSha: string,
  issues: readonly number[] = [],
): LedgerFinding[] {
  return findings.filter((f) => {
    const inScope = f.pr_ref === prNumber || (typeof f.issue_ref === 'number' && issues.includes(f.issue_ref));
    if (!inScope) return false;
    // Everything above `INFO` is "MEDIUM or higher", and a severity naming no tier is gated too.
    if (normalizeSeverity(f.severity) === 'INFO') return false;
    if (!AUTHOR_RULING_STATUSES.includes(normalizeStatus(f.status))) return false;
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
 * descend from it and differ only by regular files, written or deleted, at paths the carry step may
 * write. Anything git cannot answer is a reason.
 */
export function promotionGap(repoRoot: string, reviewedHead: string, head: string): string | null {
  if (!isAncestor(repoRoot, reviewedHead, head)) return `${reviewedHead} is not an ancestor of ${head}`;
  // Raw modes expose gitlinks and symlinks, and `--ignore-submodules=none` overrides an `ignore=all` that hides a bump.
  const diff = realGit(repoRoot, ['diff', '--raw', '--no-renames', '--ignore-submodules=none', '-z', reviewedHead, head]);
  if (!diff.ok) return `git diff ${reviewedHead} ${head} failed: ${diff.stderr.trim()}`;
  const fields = diff.stdout.split('\0');
  const other: string[] = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const [srcMode, dstMode] = fields[i].split(' ');
    const file = fields[i + 1];
    const plain =
      (srcMode === ':100644' || srcMode === ':000000') &&
      (dstMode === '100644' || dstMode === '000000');
    if (!plain || file.includes('\\') || !isCarryTargetAllowed(file, undefined, repoRoot)) other.push(file);
  }
  return other.length === 0 ? null : `changed since ${reviewedHead}: ${other.join(', ')}`;
}
