import { closedIssues } from './campaign-status/merged.ts';
import { mayHoldClaim, withForkAuthors } from './author-trust.ts';
import type { ForgeAdapter, ForgePr } from './forge-adapter/types.ts';

// Releases the contract claim labels (`config.claim_labels`) a campaign leaves behind when it
// stops or drains. It works from the forge's own label state, so it needs no lane and no record of
// who claimed what: an issue the campaign dispatched that still carries a claim label and has no
// open PR in flight is released.

const SOFT_LINK = /\b(?:part\s+of|refs?)\s*:?\s+#(\d+)/gi;

export const RELEASE_COMMENT = 'released by blackhole stop: no work in flight; claim again to continue';

const DEPENDENCY_BOT_BRANCH = /^(?:renovate|dependabot)\//;

const BRANCH_NUMBER = /(?:^|[^0-9.])([1-9]\d*)(?![0-9.])/g;

const numbersIn = (text: string, pattern: RegExp): number[] => [...text.matchAll(pattern)].map((m) => Number(m[1]));

/**
 * The whole number tokens of a branch name (`blackhole/issue-123` names 123, not 12).
 * A part of a dotted version (`release/v1.12.0`) and any number in a dependency bot's branch are versions.
 */
const issuesNamedBy = (branch: string): number[] => (DEPENDENCY_BOT_BRANCH.test(branch) ? [] : numbersIn(branch, BRANCH_NUMBER));

export const branchNamesIssue = (branch: string, issue: number): boolean => issuesNamedBy(branch).includes(issue);

/** The issues a PR works on: a closing keyword or a `Part of`/`Refs` line in its body, or the number in its head branch. */
export const linkedIssues = (pr: ForgePr): Set<number> =>
  new Set([...closedIssues(pr.body ?? ''), ...numbersIn(pr.body ?? '', SOFT_LINK), ...issuesNamedBy(pr.headRefName ?? '')]);

export const prLinksIssue = (pr: ForgePr, issue: number): boolean => linkedIssues(pr).has(issue);

/** Queue statuses of an entry this campaign worked; a `ready` or `blocked` entry may be claimed by another owner. */
export const DISPATCHED_STATUSES: readonly string[] = ['in-flight', 'merged', 'closed'];

export type ClaimReleaseReport = {
  released: Array<{ issue: number; label: string }>;
  kept: Array<{ issue: number; label: string; pr: number }>;
  failed: Array<{ issue: number; label: string; error: string }>;
};

/**
 * `issues` are the campaign's own issue numbers; `labels` the configured claim labels. Each member
 * of `issues` that carries a label and has no open linking PR loses the label and gets one comment.
 * A member with an open linking PR is kept: the PR is the work in flight, unless it is an outside one (`mayHoldClaim`). A forge error on one
 * member lands in `failed` and the pass goes on, so the report always covers every member reached.
 */
export async function releaseClaimLabels(
  adapter: Pick<ForgeAdapter, 'issueList' | 'prList' | 'labelRemove' | 'issueComment' | 'associationReader'>,
  issues: number[],
  labels: string[],
  trusted: ReadonlySet<string> = new Set(),
): Promise<ClaimReleaseReport> {
  const report: ClaimReleaseReport = { released: [], kept: [], failed: [] };
  if (labels.length === 0 || issues.length === 0) return report;
  const own = new Set(issues);
  const prs = (await withForkAuthors(adapter, await adapter.prList({ state: 'open', limit: 200 }), trusted)).filter((p) => mayHoldClaim(p, trusted));
  for (const label of labels) {
    const claimed = (await adapter.issueList({ state: 'open', labels: [label] })).filter((i) => own.has(i.number));
    for (const { number } of claimed) {
      const pr = prs.find((p) => prLinksIssue(p, number));
      if (pr) {
        report.kept.push({ issue: number, label, pr: pr.number });
        continue;
      }
      try {
        await adapter.labelRemove({ type: 'issue', number }, [label]);
        await adapter.issueComment(number, RELEASE_COMMENT);
        report.released.push({ issue: number, label });
      } catch (error) {
        report.failed.push({ issue: number, label, error: error instanceof Error ? error.message : String(error) });
      }
    }
  }
  return report;
}

/** The validated `claim_labels` of a config object: absent reads as none; a wrong type throws with the key path. */
export const readClaimLabels = (config: { claim_labels?: unknown }): string[] => {
  const raw = config.claim_labels;
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.some((l) => typeof l !== 'string' || l.trim() === '')) {
    throw new Error('claim_labels must be an array of non-empty label names');
  }
  return [...new Set(raw as string[])];
};

/**
 * The labels a dispatch claim adds: `claim_labels` when it names any, else the campaign label
 * `issue_labels.campaign`, else none. Release keeps reading `readClaimLabels` only, so the campaign
 * label is never stripped on stop. A wrong type for the campaign label throws with its key path.
 */
export const claimLabelsOrCampaign = (config: { claim_labels?: unknown; issue_labels?: unknown }): string[] => {
  const claim = readClaimLabels(config);
  if (claim.length > 0) return claim;
  const campaign = (config.issue_labels as { campaign?: unknown } | null | undefined)?.campaign;
  if (campaign === undefined) return [];
  if (typeof campaign !== 'string' || campaign.trim() === '') throw new Error('issue_labels.campaign must be a non-empty label name');
  return [campaign];
};

export type ClaimApplyReport = {
  claimed: Array<{ issue: number; label: string }>;
  failed: Array<{ issue: number; label: string; error: string }>;
};

/**
 * Adds each claim label to `issue` (the mirror of `releaseClaimLabels`). `labelAdd` is idempotent,
 * so a fix-round respawn re-claims harmlessly. A forge error on one label lands in `failed` and the
 * rest still go on: a claim never blocks dispatch.
 */
export async function applyClaimLabels(adapter: Pick<ForgeAdapter, 'labelAdd'>, issue: number, labels: string[]): Promise<ClaimApplyReport> {
  const report: ClaimApplyReport = { claimed: [], failed: [] };
  for (const label of labels) {
    try {
      await adapter.labelAdd({ type: 'issue', number: issue }, [label]);
      report.claimed.push({ issue, label });
    } catch (error) {
      report.failed.push({ issue, label, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return report;
}
