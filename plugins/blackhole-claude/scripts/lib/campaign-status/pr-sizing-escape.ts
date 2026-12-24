import type { LedgerFinding, LedgerJson, MergedPr, QueueIssue, QueueJson } from './types.ts';

export type PrSizingEscapeBucket = {
  /** Merged PRs whose merge was read from the forge; null when the merged PRs were not read. */
  merged_prs: number | null;
  /** BLOCK-severity findings created after merge and tied to that PR or a closed issue; null when the merged PRs were not read. */
  post_merge_regressions: number | null;
  /** `post_merge_regressions / merged_prs`; null when there is nothing to compare. */
  escape_rate: number | null;
};

export type PrSizingEscapeRate = {
  grouped: PrSizingEscapeBucket;
  singleton: PrSizingEscapeBucket;
};

const NOT_READ: PrSizingEscapeBucket = { merged_prs: null, post_merge_regressions: null, escape_rate: null };

const isBlockFinding = (f: LedgerFinding): boolean => {
  const sev = (f.severity ?? '').toUpperCase();
  return sev === 'BLOCK' || sev === 'HIGH' || sev === 'CRITICAL';
};

function closesForPr(pr: MergedPr, issues: Record<string, QueueIssue>): number[] {
  if (pr.closes && pr.closes.length > 0) return pr.closes;
  return Object.entries(issues)
    .filter(([, e]) => e.pr === pr.number)
    .map(([key]) => Number(key))
    .filter((n) => Number.isInteger(n) && n > 0);
}

function isGroupedPr(closes: number[], issues: Record<string, QueueIssue>, prNumber: number): boolean {
  const entries = Object.values(issues).filter((issue) => issue.pr === prNumber);
  return closes.length > 1 || entries.length > 1 || entries.some((issue) => (issue.group_members?.length ?? 0) >= 2);
}

function regressionsAfterMerge(
  mergedAt: string,
  closes: number[],
  prNumber: number,
  findings: LedgerFinding[],
): number {
  const mergedMs = Date.parse(mergedAt);
  const closed = new Set(closes);
  let n = 0;
  for (const f of findings) {
    if (!f.created_at || !isBlockFinding(f)) continue;
    if (Date.parse(f.created_at) < mergedMs) continue;
    const tiesIssue = f.issue_ref != null && closed.has(f.issue_ref);
    const tiesPr = f.pr_ref === prNumber;
    if (tiesIssue || tiesPr) n++;
  }
  return n;
}

/**
 * Post-merge escape rate for grouped vs singleton PRs since `campaignStartedAt`.
 * Grouped: closes more than one issue, has more than one queue entry, or queue `group_members` length ≥ 2. Singleton: everything else.
 * Only `mergedPrs` counts: a queue entry carries no merge time, so its later findings could not be told from its earlier ones.
 */
export function computePrSizingEscapeRate(
  queue: QueueJson,
  ledger: LedgerJson,
  mergedPrs: MergedPr[] | null,
  campaignStartedAt: string | null,
): PrSizingEscapeRate {
  if (mergedPrs === null) return { grouped: NOT_READ, singleton: NOT_READ };
  const issues = queue.issues ?? {};
  const startMs = campaignStartedAt ? Date.parse(campaignStartedAt) : Number.NaN;
  const prs = mergedPrs.filter((p) => !Number.isNaN(Date.parse(p.mergedAt)) && !(Date.parse(p.mergedAt) < startMs));

  const rate = (grouped: boolean): PrSizingEscapeBucket => {
    const inBucket = prs.map((pr) => ({ pr, closes: closesForPr(pr, issues) })).filter(({ pr, closes }) => isGroupedPr(closes, issues, pr.number) === grouped);
    const regressions = inBucket.reduce((n, { pr, closes }) => n + regressionsAfterMerge(pr.mergedAt, closes, pr.number, ledger.findings ?? []), 0);
    return { merged_prs: inBucket.length, post_merge_regressions: regressions, escape_rate: inBucket.length === 0 ? null : regressions / inBucket.length };
  };
  return { grouped: rate(true), singleton: rate(false) };
}
