import type { LedgerFinding, LedgerJson, MergedPr, QueueIssue, QueueJson } from './types.ts';

export type PrSizingEscapeBucket = {
  merged_prs: number;
  /** BLOCK-severity findings created after merge and tied to that PR or a closed issue. */
  post_merge_regressions: number;
  /** `post_merge_regressions / merged_prs`; null when there is nothing to compare. */
  escape_rate: number | null;
};

export type PrSizingEscapeRate = {
  grouped: PrSizingEscapeBucket;
  singleton: PrSizingEscapeBucket;
};

const DONE = new Set(['merged', 'closed']);

const emptyBucket = (): PrSizingEscapeBucket => ({ merged_prs: 0, post_merge_regressions: 0, escape_rate: null });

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
  if (closes.length > 1) return true;
  for (const issue of Object.values(issues)) {
    if (issue.pr === prNumber && (issue.group_members?.length ?? 0) >= 2) return true;
  }
  return false;
}

function regressionsAfterMerge(
  mergedAt: string,
  closes: number[],
  prNumber: number,
  findings: LedgerFinding[],
): number {
  const mergedMs = Date.parse(mergedAt);
  if (Number.isNaN(mergedMs)) return 0;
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
 * Grouped: closes more than one issue or queue `group_members` length ≥ 2. Singleton: everything else.
 */
export function computePrSizingEscapeRate(
  queue: QueueJson,
  ledger: LedgerJson,
  mergedPrs: MergedPr[] | null,
  campaignStartedAt: string | null,
): PrSizingEscapeRate {
  const out: PrSizingEscapeRate = { grouped: emptyBucket(), singleton: emptyBucket() };
  const findings = ledger.findings ?? [];
  const issues = queue.issues ?? {};
  const startMs = campaignStartedAt ? Date.parse(campaignStartedAt) : Number.NaN;

  const catalog = new Map<number, MergedPr>();
  for (const p of mergedPrs ?? []) {
    if (!Number.isNaN(startMs) && Date.parse(p.mergedAt) < startMs) continue;
    catalog.set(p.number, p);
  }
  for (const [key, issue] of Object.entries(issues)) {
    if (!DONE.has(issue.status ?? '') || issue.pr == null || catalog.has(issue.pr)) continue;
    const closes = issue.group_members ?? [Number(key)];
    catalog.set(issue.pr, {
      number: issue.pr,
      title: issue.title ?? '',
      mergedAt: queue.refreshed_at ?? new Date(0).toISOString(),
      closes,
    });
  }

  for (const pr of catalog.values()) {
    const closes = closesForPr(pr, issues);
    const bucket = isGroupedPr(closes, issues, pr.number) ? out.grouped : out.singleton;
    bucket.merged_prs += 1;
    bucket.post_merge_regressions += regressionsAfterMerge(pr.mergedAt, closes, pr.number, findings);
  }

  for (const bucket of [out.grouped, out.singleton]) {
    bucket.escape_rate = bucket.merged_prs === 0 ? null : bucket.post_merge_regressions / bucket.merged_prs;
  }
  return out;
}