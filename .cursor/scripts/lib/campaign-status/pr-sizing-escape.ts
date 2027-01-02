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

type IndexedIssue = { issueNum: number | null; entry: QueueIssue };
type IndexedFinding = { idx: number; createdMs: number };
type FindingsIndex = { byPr: Map<number, IndexedFinding[]>; byIssue: Map<number, IndexedFinding[]> };

function indexIssuesByPr(issues: Record<string, QueueIssue>): Map<number, IndexedIssue[]> {
  const byPr = new Map<number, IndexedIssue[]>();
  for (const [key, entry] of Object.entries(issues)) {
    const pr = entry.pr;
    if (typeof pr !== 'number') continue;
    const n = Number(key);
    const issueNum = Number.isInteger(n) && n > 0 ? n : null;
    const list = byPr.get(pr);
    if (list) list.push({ issueNum, entry });
    else byPr.set(pr, [{ issueNum, entry }]);
  }
  return byPr;
}

function indexBlockFindings(findings: LedgerFinding[]): FindingsIndex {
  const byPr = new Map<number, IndexedFinding[]>();
  const byIssue = new Map<number, IndexedFinding[]>();
  for (let idx = 0; idx < findings.length; idx++) {
    const f = findings[idx];
    if (!f.created_at || !isBlockFinding(f)) continue;
    const hasPr = f.pr_ref != null;
    const hasIssue = f.issue_ref != null;
    if (!hasPr && !hasIssue) continue;
    const createdMs = Date.parse(f.created_at);
    if (Number.isNaN(createdMs)) continue;
    const item: IndexedFinding = { idx, createdMs };
    if (hasPr) {
      const list = byPr.get(f.pr_ref as number);
      if (list) list.push(item);
      else byPr.set(f.pr_ref as number, [item]);
    }
    if (hasIssue) {
      const list = byIssue.get(f.issue_ref as number);
      if (list) list.push(item);
      else byIssue.set(f.issue_ref as number, [item]);
    }
  }
  return { byPr, byIssue };
}

function regressionsAfterMerge(
  mergedMs: number,
  closes: number[],
  prNumber: number,
  index: FindingsIndex,
): number {
  const prList = index.byPr.get(prNumber);
  if (!prList && closes.length === 0) return 0;

  const seen = new Set<number>();
  if (prList) {
    for (const item of prList) {
      if (item.createdMs < mergedMs) continue;
      seen.add(item.idx);
    }
  }
  for (const issueNum of closes) {
    const issueList = index.byIssue.get(issueNum);
    if (!issueList) continue;
    for (const item of issueList) {
      if (item.createdMs < mergedMs) continue;
      seen.add(item.idx);
    }
  }
  return seen.size;
}

const toBucket = (merged_prs: number, post_merge_regressions: number): PrSizingEscapeBucket => ({
  merged_prs,
  post_merge_regressions,
  escape_rate: merged_prs === 0 ? null : post_merge_regressions / merged_prs,
});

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
  const issuesByPr = indexIssuesByPr(queue.issues ?? {});
  const findingsIndex = indexBlockFindings(ledger.findings ?? []);
  const startMs = campaignStartedAt ? Date.parse(campaignStartedAt) : Number.NaN;

  let groupedPrs = 0;
  let groupedRegressions = 0;
  let singletonPrs = 0;
  let singletonRegressions = 0;

  for (const pr of mergedPrs) {
    const mergedMs = Date.parse(pr.mergedAt);
    if (Number.isNaN(mergedMs) || mergedMs < startMs) continue;
    const entries = issuesByPr.get(pr.number) ?? [];
    const closes = [
      ...new Set([
        ...(pr.closes ?? []),
        ...entries.map((x) => x.issueNum).filter((n): n is number => n !== null),
      ]),
    ];
    const isGrouped =
      closes.length > 1 ||
      entries.length > 1 ||
      entries.some(({ entry }) => (entry.group_members?.length ?? 0) >= 2);
    const regressions = regressionsAfterMerge(mergedMs, closes, pr.number, findingsIndex);
    if (isGrouped) {
      groupedPrs++;
      groupedRegressions += regressions;
    } else {
      singletonPrs++;
      singletonRegressions += regressions;
    }
  }

  return {
    grouped: toBucket(groupedPrs, groupedRegressions),
    singleton: toBucket(singletonPrs, singletonRegressions),
  };
}
