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

/** What to compare: `initiative` names the pilot, `since`/`until` bound `mergedAt` (inclusive ISO instants); `readCap` is the forge read cap, echoed in the header. */
export type PilotScope = { initiative?: string; since?: string; until?: string; readCap?: number };

export type ResolvedScope = { initiative: string | null; since: string | null; until: string | null; readCap?: number };

type Scopable = { number: number; headRefName?: string; mergedAt?: string | null };
type QueueEntries = { issues?: Record<string, { pr?: number | null; initiative?: string }> };

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const queueNames = (p: Scopable, queue: QueueEntries, slug?: string): boolean =>
  Object.values(queue.issues ?? {}).some((e) => e.pr === p.number && e.initiative !== undefined && (slug === undefined || e.initiative === slug));

/** A pilot PR: head `[<lane>/]<slug>-m<N>` (so `initiative/<slug>-mN` too) or a queue entry whose `initiative` is the slug. */
const isPilotPr = (p: Scopable, queue: QueueEntries, slug: string): boolean =>
  new RegExp(`^(?:[a-z0-9-]+/)?${escapeRegExp(slug)}-m\\d+$`).test(p.headRefName ?? '') || queueNames(p, queue, slug);

const isAnyInitiativePr = (p: Scopable, queue: QueueEntries): boolean => (p.headRefName ?? '').startsWith('initiative/') || queueNames(p, queue);

const instant = (iso: string | null | undefined): number => (iso ? Date.parse(iso) : Number.NaN);

/**
 * Pure: keeps the PRs merged inside the window. With a pilot slug and no explicit bound the window
 * is the pilot PRs' first..last `mergedAt`, and another initiative's PRs are dropped so they never
 * pass for singletons. Without a slug a window only filters; no scope returns the list untouched.
 * `truncated` says the listing hit its read cap: when it does not reach back to the window start
 * (the oldest pilot PR for a derived window) PRs inside the window were never read, so it throws.
 */
export function scopePrs<T extends Scopable>(prs: T[], queue: QueueEntries, scope: PilotScope | undefined, truncated = false): { prs: T[]; scope: ResolvedScope | undefined } {
  if (scope === undefined) return { prs, scope: undefined };
  const slug = scope.initiative;
  let since = scope.since ?? null;
  let until = scope.until ?? null;
  if (slug !== undefined && since === null && until === null) {
    const times = prs.filter((p) => isPilotPr(p, queue, slug)).map((p) => instant(p.mergedAt)).filter((t) => !Number.isNaN(t));
    if (times.length > 0) {
      since = new Date(Math.min(...times)).toISOString().replace('.000Z', 'Z');
      until = new Date(Math.max(...times)).toISOString().replace('.000Z', 'Z');
    }
  }
  const lo = since === null ? -Infinity : Date.parse(since);
  if (truncated) {
    const oldest = Math.min(...prs.map((p) => instant(p.mergedAt)).filter((t) => !Number.isNaN(t)));
    const derived = slug !== undefined && scope.since === undefined && scope.until === undefined;
    if (oldest > lo || (derived && oldest >= lo)) {
      throw new Error(`the window starts at ${since ?? 'the beginning'}, before the oldest PR read (${Number.isFinite(oldest) ? new Date(oldest).toISOString() : 'none'}) and the listing is full at ${scope.readCap ?? 'the cap'}; PRs inside the window may be missing, raise --read-cap`);
    }
  }
  const hi = until === null ? Infinity : Date.parse(until);
  const kept = prs.filter((p) => {
    const t = instant(p.mergedAt);
    if (Number.isNaN(t) || t < lo || t > hi) return false;
    return slug === undefined || isPilotPr(p, queue, slug) || !isAnyInitiativePr(p, queue);
  });
  return { prs: kept, scope: { initiative: slug ?? null, since, until, ...(scope.readCap === undefined ? {} : { readCap: scope.readCap }) } };
}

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
 * `select` narrows the listed merged PRs (a window, say) before the per-PR reads, which are the cost.
 */
export async function pilotFactsFromForge(
  adapter: ForgeAdapter,
  limit: number = MERGED_PR_LIMIT,
  onUnread?: (failed: number, merged: number) => void,
  select?: <T extends Scopable>(listed: T[], truncated: boolean) => T[],
): Promise<PilotPrFact[]> {
  const prs = await adapter.prList({ state: 'all', limit });
  const listed = prs.filter((p) => p.state === 'MERGED' && p.mergedAt);
  const merged = select ? select(listed, prs.length >= limit) : listed;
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

export type PilotInput = { prs: PilotPrFact[]; queue: QueueJson; ledger: LedgerJson; scope?: PilotScope };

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

export type PilotComparison = { initiative: GroupRow; singleton: GroupRow; pr_sizing_escape: PrSizingEscapeRate; scope?: ResolvedScope };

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
    block: p.mergedAt ? sumKnown([escape.grouped.post_merge_regressions, escape.singleton.post_merge_regressions]) : null,
  };
}

const isInitiativePr = (p: PilotPrFact, input: PilotInput, slug?: string): boolean =>
  slug === undefined ? isAnyInitiativePr(p, input.queue) : isPilotPr(p, input.queue, slug);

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
  const { prs, scope } = scopePrs(input.prs, input.queue, input.scope);
  for (const p of prs) (isInitiativePr(p, input, input.scope?.initiative) ? initiative : singleton).push(viewOf(p, input));
  const merged: MergedPr[] = prs.map((p) => ({ number: p.number, title: p.title ?? '', mergedAt: p.mergedAt ?? '', closes: closedIssues(p.body ?? '') }));
  return {
    initiative: toRow(initiative),
    singleton: toRow(singleton),
    pr_sizing_escape: computePrSizingEscapeRate(input.queue, input.ledger, merged, null),
    ...(scope === undefined ? {} : { scope }),
  };
}

const cell = (v: number | null): string => (v === null ? 'n/a' : String(v));

const scopeLine = (s: ResolvedScope): string =>
  [
    s.initiative === null ? 'all PRs' : `initiative ${s.initiative}`,
    `merged ${s.since ?? 'any'} .. ${s.until ?? 'any'}`,
    ...(s.readCap === undefined ? [] : [`newest ${s.readCap} PRs read and filtered client-side`]),
  ].join(', ');

export function renderComparison(t: PilotComparison): string {
  const row = (name: string, r: GroupRow): string =>
    r.prs === 0 && name === 'initiative'
      ? `| ${name} | 0 | no initiative PRs | | | | | |`
      : `| ${name} | ${r.prs} | ${cell(r.lines)} | ${cell(r.files)} | ${r.issues} | ${cell(r.review_rounds)} | ${cell(r.ci_reds)} | ${cell(r.post_merge_block)} |`;
  const e = t.pr_sizing_escape;
  const rate = (r: number | null): string => (r === null ? 'n/a' : r.toFixed(2));
  const header = t.scope === undefined ? [] : [scopeLine(t.scope), ''];
  return [
    ...header,
    '| group | PRs | lines | files | issues | review rounds | CI reds | post-merge BLOCK |',
    '|---|---|---|---|---|---|---|---|',
    row('initiative', t.initiative),
    row('singleton', t.singleton),
    '',
    `pr_sizing_escape: grouped ${e.grouped.post_merge_regressions}/${e.grouped.merged_prs} (${rate(e.grouped.escape_rate)}), singleton ${e.singleton.post_merge_regressions}/${e.singleton.merged_prs} (${rate(e.singleton.escape_rate)})`,
  ].join('\n');
}
