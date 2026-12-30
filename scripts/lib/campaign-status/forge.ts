import { crossRepoBlockers, type CrossRepoBlocker, type CrossRepoDep, type CrossRepoLandingReader } from '../../forge-deps.ts';
import { issueMatchesScope, type CampaignScope } from '../../forge-scope.ts';
import { errorLine } from '../error-line.ts';
import type { ForgeAdapter, ForgeIssue, ForgeType } from '../forge-adapter/types.ts';
import { closedIssues } from './merged.ts';
import { isCutInsideWindow, type MergedRead } from './issues-per-pr.ts';
import type { ForgeCounts } from './types.ts';

// Open-issue and open-PR counts, and the merged PRs, read through the forge adapter of the
// configured forge (GitHub, Gitea or GitLab). Scope (milestone, labels) is applied to the fetched
// rows with the same matcher the sync uses, so both read one definition.
/** Maximum open issues or open PRs read per status run; a read that fills this limit may be truncated. */
export const COUNT_LIMIT = 1000;

/** The newest PRs of any state read to find the merged ones: a few pages, not the whole history. */
export const MERGED_PR_LIMIT = 300;
/** The most PRs read when `MERGED_PR_LIMIT` does not reach the start of the issues-per-pull-request window. */
export const WINDOW_PR_LIMIT = 1500;

/** The open issues, read once per status run and shared by every consumer; `ok: false` keeps the error text. */
export type OpenIssueRead = { ok: true; issues: ForgeIssue[] } | { ok: false; error: string };

export async function readOpenIssues(adapter: ForgeAdapter): Promise<OpenIssueRead> {
  try {
    return { ok: true, issues: await adapter.issueList({ state: 'open', limit: COUNT_LIMIT }) };
  } catch (error) {
    return { ok: false, error: errorText(error) };
  }
}

/** Counts from `open` when the caller already read the open issues; otherwise reads them itself. */
export async function fetchForgeCounts(scope: CampaignScope, adapter: ForgeAdapter, open?: OpenIssueRead): Promise<ForgeCounts> {
  const read = open ?? (await readOpenIssues(adapter));
  if (!read.ok) return { openIssues: 0, openPrs: 0, ok: false, error: read.error };
  const openIssues = read.issues.filter((i) => issueMatchesScope(i, scope)).length;
  // A PR-list failure must never render as a clean zero (issue #864): `ok: false` with the
  // error text, while the issue count that did succeed stays populated.
  try {
    const prs = await adapter.prList({ state: 'open', limit: COUNT_LIMIT });
    return { openIssues, openPrs: prs.length, openPrList: prs.map((p) => ({ number: p.number, title: p.title })), ok: true };
  } catch (error) {
    return { openIssues, openPrs: 0, ok: false, error: errorText(error) };
  }
}

/**
 * The merged PRs among the newest `MERGED_PR_LIMIT`, or among the newest `WINDOW_PR_LIMIT` when the first read was cut inside
 * the window of `issuesPerPr`; the first read stands, cut, when the longer one fails. Null when the first read failed: "not
 * read" is never an empty list.
 */
export async function fetchMergedPrs(adapter: ForgeAdapter, now: number): Promise<MergedRead | null> {
  const read = async (limit: number): Promise<MergedRead> => {
    const listed = await adapter.prList({ state: 'all', limit });
    const prs = listed
      .filter((p) => p.state === 'MERGED' && p.mergedAt)
      .map((p) => ({ number: p.number, title: p.title, mergedAt: p.mergedAt as string, closes: closedIssues(p.body), labels: p.labels }));
    const opened = listed.length >= limit ? earliestTimestamp(listed) : null;
    return { prs, cut_at: listed.length >= limit ? (opened ?? new Date(now).toISOString()) : null };
  };
  try {
    const newest = await read(MERGED_PR_LIMIT);
    if (!isCutInsideWindow(newest, now)) return newest;
    return await read(WINDOW_PR_LIMIT).catch((error) => {
      console.error(`status: only the newest ${MERGED_PR_LIMIT} PRs read: ${errorLine(errorText(error))}`);
      return newest;
    });
  } catch (error) {
    console.error(`status: merged PRs not read, the report leaves them out: ${errorLine(errorText(error))}`);
    return null;
  }
}

/**
 * Unmet cross-repo dependencies of the open issues numbered in `queueIssues`, from their bodies'
 * `Depends on owner/repo#N` lines and the cross-repo edges declared on their PRs (`forgeDeclared`).
 * Null when the open issues could not be read: "not read" is never "none".
 */
export function crossRepoBlockersOf(
  open: OpenIssueRead,
  queueIssues: Set<number>,
  read: CrossRepoLandingReader,
  forgeDeclared?: Map<number, CrossRepoDep[]>,
  forge?: ForgeType,
): CrossRepoBlocker[] | null {
  if (!open.ok) return null;
  return crossRepoBlockers(open.issues.filter((i) => queueIssues.has(i.number)), read, forgeDeclared, forge);
}

function parseTimestamp(at: string | null | undefined): { at: string; ms: number } | null {
  if (typeof at !== 'string' || !at) return null;
  const ms = Date.parse(at);
  return Number.isNaN(ms) ? null : { at, ms };
}

function earliestTimestamp(listed: ReadonlyArray<{ createdAt?: string | null; mergedAt?: string | null }>): string | null {
  let earliest: { at: string; ms: number } | null = null;
  for (const p of listed) {
    // GitLab rows carry no opening time; the merge time is later, so it can only make the reach look shorter.
    const candidate = parseTimestamp(p.createdAt) ?? parseTimestamp(p.mergedAt);
    if (candidate && (!earliest || candidate.ms < earliest.ms)) earliest = candidate;
  }
  return earliest?.at ?? null;
}

function errorText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes('Unexpected token') || message.includes('JSON') ? 'the forge answered with invalid JSON' : message;
}
