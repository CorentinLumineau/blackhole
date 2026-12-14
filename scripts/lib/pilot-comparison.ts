import { computePrSizingEscapeRate, type PrSizingEscapeRate } from './campaign-status/pr-sizing-escape.ts';
import { closedIssues } from './campaign-status/merged.ts';
import { MERGED_PR_LIMIT } from './campaign-status/forge.ts';
import type { LedgerJson, MergedPr, QueueJson } from './campaign-status/types.ts';
import type { ForgeAdapter } from './forge-adapter/types.ts';

/** One PR as `gh pr list --json number,title,headRefName,additions,deletions,changedFiles,mergedAt,body,statusCheckRollup` returns it; any field may be absent. */
export type PilotPrFact = {
  number: number;
  title?: string;
  headRefName?: string;
  additions?: number;
  deletions?: number;
  changedFiles?: number;
  mergedAt?: string;
  body?: string;
  statusCheckRollup?: { conclusion?: string | null }[];
};

/** `undefined` when the read failed, so the fact renders `n/a` rather than `0` or an aborted table. */
const orUnknown = async <T>(read: () => Promise<T>): Promise<T | undefined> => {
  try {
    return await read();
  } catch {
    return undefined;
  }
};

/**
 * The merged PRs of the adapter's repo as `PilotPrFact`s. Lines and files come from `prView` (a
 * backend that reports none, GitLab, leaves them `n/a`) and CI reds from `prChecks`, one read of
 * each per merged PR, so the cost is bounded by `limit`. A failed PR-list read rejects: an empty
 * table must never stand for "the forge could not be read"; a failed per-PR read leaves that PR's
 * fact `n/a`. The group sums add only the PRs that were read, so `onUnread(failed, merged)` is
 * called once when any per-PR read failed: a partial total must never pass for a complete one.
 */
export async function pilotFactsFromForge(
  adapter: ForgeAdapter,
  limit: number = MERGED_PR_LIMIT,
  onUnread?: (failed: number, merged: number) => void,
): Promise<PilotPrFact[]> {
  const prs = await adapter.prList({ state: 'all', limit });
  const merged = prs.filter((p) => p.state === 'MERGED' && p.mergedAt);
  const facts: PilotPrFact[] = [];
  let failed = 0;
  for (const p of merged) {
    const view = await orUnknown(() => adapter.prView(p.number));
    const checks = await orUnknown(() => adapter.prChecks(p.number));
    if (view === undefined || checks === undefined) failed += 1;
    facts.push({
      number: p.number,
      title: p.title,
      headRefName: p.headRefName,
      mergedAt: p.mergedAt as string,
      body: p.body,
      ...(view?.additions === undefined ? {} : { additions: view.additions }),
      ...(view?.deletions === undefined ? {} : { deletions: view.deletions }),
      ...(view?.changedFiles === undefined ? {} : { changedFiles: view.changedFiles }),
      ...(checks === undefined ? {} : { statusCheckRollup: checks.map((c) => ({ conclusion: c.conclusion })) }),
    });
  }
  if (failed > 0) onUnread?.(failed, merged.length);
  return facts;
}

export type PilotInput = { prs: PilotPrFact[]; queue: QueueJson; ledger: LedgerJson };

/** `null` means the fact was not read; it renders `n/a`, never `0`. */
export type GroupRow = {
  prs: number;
  lines: number | null;
  files: number | null;
  issues: number;
  review_rounds: number | null;
  ci_reds: number | null;
  post_merge_block: number | null;
};

export type PilotComparison = { initiative: GroupRow; singleton: GroupRow; pr_sizing_escape: PrSizingEscapeRate };

const sumKnown = (values: (number | null)[]): number | null => {
  const known = values.filter((v): v is number => v !== null);
  return known.length === 0 ? null : known.reduce((a, b) => a + b, 0);
};

type PrView = { lines: number | null; files: number | null; issues: number; rounds: number | null; reds: number | null; block: number | null };

function viewOf(p: PilotPrFact, input: PilotInput): PrView {
  const entries = Object.values(input.queue.issues ?? {}).filter((e) => e.pr === p.number);
  const closes = closedIssues(p.body ?? '');
  const roundValues = entries.map((e) => e.rounds_to_lgtm ?? e.review_iteration ?? null).filter((v): v is number => v !== null);
  const catalog: MergedPr = { number: p.number, title: p.title ?? '', mergedAt: p.mergedAt ?? '', closes };
  const escape = computePrSizingEscapeRate({ issues: {} }, input.ledger, [catalog], null);
  return {
    lines: p.additions === undefined || p.deletions === undefined ? null : p.additions + p.deletions,
    files: p.changedFiles ?? null,
    issues: closes.length > 0 ? closes.length : entries.length,
    rounds: roundValues.length === 0 ? null : Math.max(...roundValues),
    reds: p.statusCheckRollup === undefined ? null : p.statusCheckRollup.filter((c) => c.conclusion === 'FAILURE').length,
    block: p.mergedAt ? escape.grouped.post_merge_regressions + escape.singleton.post_merge_regressions : null,
  };
}

const isInitiativePr = (p: PilotPrFact, input: PilotInput): boolean =>
  (p.headRefName ?? '').startsWith('initiative/') ||
  Object.values(input.queue.issues ?? {}).some((e) => e.pr === p.number && e.initiative !== undefined);

const toRow = (views: PrView[]): GroupRow => ({
  prs: views.length,
  lines: sumKnown(views.map((v) => v.lines)),
  files: sumKnown(views.map((v) => v.files)),
  issues: views.reduce((a, v) => a + v.issues, 0),
  review_rounds: sumKnown(views.map((v) => v.rounds)),
  ci_reds: sumKnown(views.map((v) => v.reds)),
  post_merge_block: sumKnown(views.map((v) => v.block)),
});

/** Pure: initiative-milestone PRs against singleton PRs; the escape footer is `computePrSizingEscapeRate` over the same input. */
export function buildComparison(input: PilotInput): PilotComparison {
  const initiative: PrView[] = [];
  const singleton: PrView[] = [];
  for (const p of input.prs) (isInitiativePr(p, input) ? initiative : singleton).push(viewOf(p, input));
  const merged: MergedPr[] = input.prs.map((p) => ({ number: p.number, title: p.title ?? '', mergedAt: p.mergedAt ?? '', closes: closedIssues(p.body ?? '') }));
  return {
    initiative: toRow(initiative),
    singleton: toRow(singleton),
    pr_sizing_escape: computePrSizingEscapeRate(input.queue, input.ledger, merged, null),
  };
}

const cell = (v: number | null): string => (v === null ? 'n/a' : String(v));

export function renderComparison(t: PilotComparison): string {
  const row = (name: string, r: GroupRow): string =>
    r.prs === 0 && name === 'initiative'
      ? `| ${name} | 0 | no initiative PRs | | | | | |`
      : `| ${name} | ${r.prs} | ${cell(r.lines)} | ${cell(r.files)} | ${r.issues} | ${cell(r.review_rounds)} | ${cell(r.ci_reds)} | ${cell(r.post_merge_block)} |`;
  const e = t.pr_sizing_escape;
  const rate = (r: number | null): string => (r === null ? 'n/a' : r.toFixed(2));
  return [
    '| group | PRs | lines | files | issues | review rounds | CI reds | post-merge BLOCK |',
    '|---|---|---|---|---|---|---|---|',
    row('initiative', t.initiative),
    row('singleton', t.singleton),
    '',
    `pr_sizing_escape: grouped ${e.grouped.post_merge_regressions}/${e.grouped.merged_prs} (${rate(e.grouped.escape_rate)}), singleton ${e.singleton.post_merge_regressions}/${e.singleton.merged_prs} (${rate(e.singleton.escape_rate)})`,
  ].join('\n');
}
