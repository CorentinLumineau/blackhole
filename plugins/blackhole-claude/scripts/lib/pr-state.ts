import { closedIssues } from './campaign-status/merged.ts';
import { DONE_STATUSES } from './campaign-status/queue.ts';
import type { QueueIssue } from './campaign-status/types.ts';
import { parseCampaignWorkerBranch } from './campaign-branch.ts';
import type { ForgePr } from './forge-adapter/types.ts';
import { DEFAULT_CLAIM_LEASE_HOURS, isClaimStale } from './lane.ts';
import { isAgentPr } from './open-pr-cap.ts';
import { reviewVerdict } from './pareto-order.ts';

// The one state of a pull request (`lifecycle.ts` `pull_request`), derived from the forge and the queue and never stored.

type Issues = Record<string, QueueIssue>;
export const PR_STATES = ['open', 'checks-failing', 'in-review', 'changes-requested', 'mergeable', 'held', 'stale', 'superseded', 'merged', 'closed'] as const;
export type PrState = (typeof PR_STATES)[number];

/** Hours without activity after which a pull request is stale: a weekend passes before anyone else picks it up. */
export const STALE_PR_HOURS = 72;

export type PrView = {
  issues: Issues;
  /** Pull requests that wait on a person, or on one that does (`prHolds`). */
  held: ReadonlySet<number>;
  now: number;
  lane?: string | null;
};

/** The issues a pull request works on: its closing keywords, else the number in its worker branch. */
export function issuesOfPr(pr: Pick<ForgePr, 'body' | 'headRefName'>): number[] {
  const named = closedIssues(pr.body ?? '');
  const branch = parseCampaignWorkerBranch(pr.headRefName ?? '');
  return named.length ? named : branch ? [branch.issue] : [];
}

/** The live queue entries a pull request belongs to: the ones that link it, and the ones it says it closes. */
export const liveEntriesOf = (pr: ForgePr, issues: Issues): QueueIssue[] => {
  const named = new Set(issuesOfPr(pr).map(String));
  return Object.entries(issues).flatMap(([n, e]) => (!DONE_STATUSES.includes(e.status ?? '') && (e.pr === pr.number || named.has(n)) ? [e] : []));
};

/** A link that leaves its issue open: a pull request with only this one on its own issue delivers a part, or what comes after, not the issue again. */
export const NON_CLOSING_LINK = /\b(?:part\s+of|follows)\s*:?\s+#(\d+)/gi;

/**
 * The merged pull request that finished every issue an open agent pull request works on; null while one of them is still to do.
 * Only a pull request opened later (a higher number) supersedes: it merged while this one was open. One opened before may have
 * merged before this one existed, which is then a follow-up.
 */
export function supersededBy(pr: ForgePr, issues: Issues, lane?: string | null): number | null {
  if (pr.state !== 'OPEN' || !isAgentPr(pr, { lane })) return null;
  const body = pr.body ?? '';
  const named = issuesOfPr(pr);
  if (!closedIssues(body).length && [...body.matchAll(NON_CLOSING_LINK)].some(([, n]) => named.includes(Number(n)))) return null;
  const by = named.map((n) => issues[String(n)]).map((e) => (e?.status === 'merged' && typeof e.pr === 'number' && e.pr > pr.number ? e.pr : null));
  return named.length && by.every((n) => n !== null) ? by[0] : null;
}

/** A superseded pull request nobody touched for a day: one a person still pushes to carries something the merged one did not. */
export const isSupersededAndQuiet = (pr: ForgePr, view: PrView): boolean =>
  prStateOf(pr, view) === 'superseded' && isClaimStale({ updatedAt: pr.updatedAt, activityAt: pr.createdAt, now: view.now, leaseHours: DEFAULT_CLAIM_LEASE_HOURS });

const prVerdict = (entries: QueueIssue[]) => {
  const facts = entries.flatMap((e) => (e.pr_facts?.verdict ? [e.pr_facts.verdict] : []));
  if (facts.length) return facts.find((v) => v !== 'LGTM') ?? 'LGTM';
  const dated = entries.filter((e) => e.last_review);
  if (!dated.length) return null;
  const maxAt = Math.max(...dated.map((e) => Date.parse(e.last_review!.at) || 0));
  const latest = dated.filter((e) => (Date.parse(e.last_review!.at) || 0) === maxAt);
  const verdicts = latest.map(reviewVerdict).filter((v): v is NonNullable<typeof v> => v !== null);
  return verdicts.find((v) => v !== 'LGTM') ?? verdicts[0] ?? null;
};

/** The state of `pr`. A hold wins over all but the end, so nothing that waits on a person is ever read as abandoned. */
export function prStateOf(pr: ForgePr, view: PrView): PrState {
  if (pr.state === 'MERGED') return 'merged';
  if (pr.state === 'CLOSED') return 'closed';
  if (view.held.has(pr.number)) return 'held';
  if (supersededBy(pr, view.issues, view.lane) !== null) return 'superseded';
  const entries = liveEntriesOf(pr, view.issues);
  const dispatches = entries.flatMap((e) => (e.dispatch ? [e.dispatch] : []));
  if (dispatches.length) return dispatches.some((d) => d.step === 'review') ? 'in-review' : 'open';
  if (isClaimStale({ updatedAt: pr.updatedAt, activityAt: pr.createdAt, now: view.now, leaseHours: STALE_PR_HOURS })) return 'stale';
  if (pr.mergeable === false || entries.some((e) => /\bci-red\b/.test(e.notes ?? ''))) return 'checks-failing';
  const verdict = prVerdict(entries);
  if (verdict === 'LGTM') return 'mergeable';
  return verdict === null ? 'open' : 'changes-requested';
}
