import { existsSync } from 'node:fs';
import path from 'node:path';
import { runGhApiRestJson } from './cli.ts';
import { runGtApiJson, withHostOf } from './gt-cli.ts';
import { errorLine } from '../error-line.ts';
import { campaignRepo } from '../campaign-repo.ts';
import type { ForgeType } from './types.ts';

export type PrLandingState = 'open' | 'merged' | 'closed-unmerged' | 'folded-into';

export type PrLanding = {
  state: PrLandingState;
  mergedAt: string | null;
  /** When a pull request closed unmerged was closed; absent when the forge did not say. */
  closedAt?: string;
  mergeCommitSha: string | null;
  foldedIntoPr?: number | null;
};

type PrRow = {
  state?: string;
  merged?: boolean;
  merged_at?: string | null;
  closed_at?: string | null;
  merge_commit_sha?: string | null;
  body?: string | null;
  head?: { sha?: string | null; ref?: string | null } | null;
  base?: { ref?: string | null } | null;
};

const FOLD_MARKER_RE = /^Folded-Into:[ \t]*#(\d+)[ \t]*\r?$/m;

/** The top PR number named by a `Folded-Into: #N` trailer on its own line, or null; prose is never a marker. */
export const parseFoldMarker = (text: string | null | undefined): number | null => {
  if (typeof text !== 'string' || text === '') return null;
  const match = text.match(FOLD_MARKER_RE);
  if (!match) return null;
  const pr = Number(match[1]);
  return Number.isSafeInteger(pr) && pr > 0 ? pr : null;
};

/**
 * Landing of a PR from its REST row. The forge's merged flag (GitHub `merged`, Gitea `merged_at`)
 * is the only evidence: a squash or rebase landing is never an ancestor of the base, so history
 * cannot answer this. A closed unmerged PR is `folded-into` only when it carries a `Folded-Into`
 * trailer and `resolveTop` returns an open or merged row for the named PR; with no resolver, or any
 * other top, it stays `closed-unmerged` (fail closed). A row with no `state` is unreadable (null), never "open".
 */
export const prLandingFromRow = (row: PrRow | null | undefined, resolveTop?: (pr: number) => PrRow | null): PrLanding | null => {
  if (row === null || row === undefined || typeof row.state !== 'string') return null;
  const mergedAt = row.merged_at ?? null;
  const mergeCommitSha = row.merge_commit_sha ?? null;
  if (row.merged === true || mergedAt !== null) return { state: 'merged', mergedAt, mergeCommitSha };
  if (row.state === 'open') return { state: 'open', mergedAt: null, mergeCommitSha: null };
  if (row.state !== 'closed') return null;
  const foldedIntoPr = parseFoldMarker(row.body);
  if (foldedIntoPr !== null && resolveTop !== undefined) {
    const topState = prLandingFromRow(resolveTop(foldedIntoPr))?.state;
    if (topState === 'open' || topState === 'merged') return { state: 'folded-into', mergedAt: null, mergeCommitSha: null, foldedIntoPr };
  }
  return { state: 'closed-unmerged', mergedAt: null, mergeCommitSha: null, ...(row.closed_at ? { closedAt: row.closed_at } : {}) };
};

/**
 * The `--repo-slug` a script was given, with the instance the campaign's `config.repo` names in front when the slug names
 * none. Gitea only: the sync and the claims of a campaign go by `config.repo`, and a script beside them must reach the same one.
 * The config is the one beside `queue`, else the one of `checkout`: a copy of the queue has none, and neither has a linked worktree.
 */
export const campaignSlug = (forge: ForgeType, slug: string, { queue, checkout }: { queue?: string; checkout: string }): string => {
  if (forge !== 'gitea') return slug;
  const beside = path.join(path.resolve(checkout), '.blackhole');
  const campaignDirs = queue === undefined ? [beside] : [path.dirname(path.resolve(queue)), beside];
  const configured = campaignDirs.find((dir) => existsSync(path.join(dir, 'config.json')));
  return configured === undefined ? slug : withHostOf(campaignRepo(configured), slug);
};

export type PrRowFetcher = (forge: ForgeType, repo: string, pr: number) => PrRow | null;

/**
 * Reads the rows through the forge's CLI. A Gitea repo without a host is on the instance `named` names, else on the
 * one the origin of `checkout` names.
 */
export const prRowFetcher = (checkout?: string, named = ''): PrRowFetcher => (forge, repo, pr) => {
  if (forge === 'github') return runGhApiRestJson<PrRow>('GET', `repos/${repo}/pulls/${pr}`);
  if (forge === 'gitea') {
    const target = { repo: withHostOf(named, repo), checkout };
    return runGtApiJson<PrRow>('GET', `repos/${repo.split('/').slice(-2).join('/')}/pulls/${pr}`, undefined, target).data;
  }
  return null;
};

const defaultFetch = prRowFetcher();

const fetchPrRow = (
  forge: ForgeType,
  repo: string,
  pr: number,
  fetchRow: PrRowFetcher = defaultFetch,
): PrRow | null => {
  if (forge !== 'github' && forge !== 'gitea') return null;
  try {
    return fetchRow(forge, repo, pr);
  } catch (error) {
    console.error(`PR #${pr} of ${repo} not read: ${errorLine(error)}`);
    return null;
  }
};

/** The landing of `pr`, read through the forge's REST channel. Null when the read fails or the forge has no reader. */
export const readPrLanding = (
  forge: ForgeType,
  repo: string,
  pr: number,
  fetchRow: PrRowFetcher = defaultFetch,
): PrLanding | null =>
  prLandingFromRow(fetchPrRow(forge, repo, pr, fetchRow), (top) => (top === pr ? null : fetchPrRow(forge, repo, top, fetchRow)));

/**
 * Head commit of `pr` as the forge reports it. A merged PR keeps this value after its branch is
 * deleted, and `refs/pull/<pr>/head` still resolves it, which is how a stacked child recovers a
 * parent tip that was never captured. Null when the read fails or the row carries no 40-hex sha.
 */
export const readPrHeadSha = (
  forge: ForgeType,
  repo: string,
  pr: number,
  fetchRow: PrRowFetcher = defaultFetch,
): string | null => {
  const sha = fetchPrRow(forge, repo, pr, fetchRow)?.head?.sha;
  return typeof sha === 'string' && /^[0-9a-f]{40}$/.test(sha) ? sha : null;
};

const validRef = (ref: string | null | undefined): string | null =>
  typeof ref !== 'string' || ref === '' || ref.startsWith('-') || /\s/.test(ref) ? null : ref;

/**
 * Head branch ref of `pr` as the forge reports it (e.g. `antigravity/issue-2065`).
 * Null when the read fails or the ref is missing, empty, whitespace-containing, or dash-leading.
 */
export const readPrHeadRef = (
  forge: ForgeType,
  repo: string,
  pr: number,
  fetchRow: PrRowFetcher = defaultFetch,
): string | null => validRef(fetchPrRow(forge, repo, pr, fetchRow)?.head?.ref);

/** Base branch ref of `pr` as the forge reports it, under the same rules as `readPrHeadRef`. */
export const readPrBaseRef = (
  forge: ForgeType,
  repo: string,
  pr: number,
  fetchRow: PrRowFetcher = defaultFetch,
): string | null => validRef(fetchPrRow(forge, repo, pr, fetchRow)?.base?.ref);
