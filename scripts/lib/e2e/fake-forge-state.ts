import { createHash } from 'node:crypto';
import { closedIssues } from '../campaign-status/merged.ts';
import type { RestCheckRun, RestIssueRow, RestPrRow, RestStatus } from '../forge-adapter/github-rest.ts';
import type { GhCommit, GhFile } from './fake-forge-json.ts';

// Shared state types, row factories, and pure response/state helpers for the e2e fake forge.

/** Keys `mapRestIssue` reads; the fake's rows carry exactly these (contract-tested against a recorded real row). */
export const ISSUE_ROW_KEYS = ['number', 'title', 'body', 'labels', 'milestone', 'state', 'updated_at', 'assignees', 'user', 'author_association'] as const;
/** Keys `mapRestPr` reads. A row of the pull list has no `mergeable`: GitHub computes it for the single read only. */
export const PR_ROW_KEYS = ['number', 'title', 'body', 'head', 'base', 'draft', 'created_at', 'updated_at', 'state', 'merged_at', 'labels', 'mergeable', 'user', 'author_association'] as const;

export type FakeReview = {
  id: number;
  state: string;
  body: string;
  user: { login: string };
  submitted_at: string;
};

export type FakeStackRow = {
  number: number;
  open: boolean;
  base?: { ref?: string };
  pull_requests?: Array<{ number: number; state: string; head?: { ref?: string; sha?: string } }>;
};

export type FakeMergeAsyncEntry = {
  uuid?: string;
  pollsUntilMerged?: number;
  pollCount?: number;
  status?: 'enqueued' | 'pending' | 'merged' | 'failed' | 'refused';
  message?: string;
  /** Runtime failure recorded when a poll rejects a non-open PR; cleared on re-enqueue so it does not poison reopened PRs. */
  pollFailureMessage?: string;
};

export type FakeComment = { id: number; body: string; created_at?: string | null; author_association?: string | null };

export type ForgeState = {
  repo: string;
  user?: { login: string };
  issues: Array<Partial<RestIssueRow> & { number: number; title: string; body_pad_bytes?: number }>;
  /** `base_sha_at_merge` is fake-only: the base's commit when the PR merged, from which its files and commits are read. */
  prs: Array<Partial<RestPrRow> & { number: number; title: string; body_pad_bytes?: number; base_sha_at_merge?: string }>;
  reviews?: Record<string, FakeReview[]>;
  checkRuns?: Record<string, RestCheckRun[]>;
  statuses?: Record<string, RestStatus[]>;
  workflowRuns?: Record<string, Array<Record<string, unknown>>>;
  workflowJobs?: Record<string, Array<Record<string, unknown>>>;
  jobLogs?: Record<string, string>;
  prFiles?: Record<string, string[]>;
  /** Tip sha by branch name, for a run with no local origin to read it from. */
  branches?: Record<string, string>;
  stacks?: FakeStackRow[];
  mergeAsync?: Record<string, FakeMergeAsyncEntry>;
  comments?: Record<string, FakeComment[]>;
};

export type ForgeWrite = { op: string; [detail: string]: unknown };

export type HandleResult = { state: ForgeState; status: number; stdout: string; stderr: string; write?: ForgeWrite };

/** What `gh` reads from the checkout it runs in: `branch` is the current branch, which `gh pr view|checks|diff` with no number resolves. */
export type ForgeContext = {
  branch?: string;
  /** `git diff <base>...<head>` read from the run's origin, for `gh pr diff`; undefined when it cannot be read. */
  diff?: (baseRef: string, headRef: string) => string | undefined;
  /** The commit a branch of the run's origin points at, so a PR's head is the pushed commit; undefined when unread. */
  headSha?: (ref: string) => string | undefined;
  /** Keeps `refs/pull/<number>/head` of these PRs on the run's origin, as GitHub does; writes nothing without a local origin. */
  pullHeads?: (heads: Array<{ number: number; sha: string }>) => void;
  /** Writes a PR's merge onto the origin's base branch: its new sha, a conflict GitHub would refuse, a failure the
   *  call reports, or undefined when there is no origin to write (the merge then stays in the forge, with a synthetic
   *  sha). */
  merge?: (pr: { number: number; title: string; base: string; head: string; method: string }) => { sha: string } | { conflict: true } | { failed: string } | undefined;
  /** A PR's files and commits between two revisions of the run's origin, as `gh pr view --json files|commits` prints
   *  them; undefined when they cannot be read (no local origin, or a revision it lacks). */
  files?: (baseRev: string, headRev: string) => GhFile[] | undefined;
  commits?: (baseRev: string, headRev: string) => GhCommit[] | undefined;
  /** The host jq run as gh's `--jq` (`jq -r -c <filter>` over the answer); undefined when the host has none. */
  jq?: (filter: string, json: string) => { ok: true; out: string } | { ok: false; err: string };
};

/** Exit status of an argv the fake does not script: the caller must not guess an answer. */
export const UNSCRIPTED_STATUS = 97;

export const FIXED_TIME = '2026-01-01T00:00:00Z';

// `gh api rate_limit`'s core budget: never spent, and a reset far enough ahead that no pacing check waits on it.
export const RATE_LIMIT = { limit: 5000, used: 0, remaining: 5000, reset: 4102444800 };

const paddedBody = (body: string | null | undefined, pad?: number): string => {
  const base = body ?? '';
  return typeof pad === 'number' && pad > 0 ? `${base}${base ? '\n' : ''}${'x'.repeat(pad)}` : base;
};

/** A deterministic 40-hex head sha, so a rerun opens the same PR. */
export const shaOf = (seed: string): string => createHash('sha1').update(seed).digest('hex');

/** A row that names no author was filed by the repo's owner; a scenario about another author says so. */
const authorOf = ({ user, author_association }: Pick<RestIssueRow, 'user' | 'author_association'>): Pick<RestIssueRow, 'user' | 'author_association'> => ({
  user: user === undefined ? { login: 'e2e' } : user,
  author_association: author_association === undefined ? 'OWNER' : author_association,
});

export const issueRow = (partial: ForgeState['issues'][number]): RestIssueRow => ({
  number: partial.number,
  title: partial.title,
  body: paddedBody(partial.body, partial.body_pad_bytes),
  labels: (partial.labels ?? []).map((l) => (typeof l === 'string' ? { name: l } : l)),
  milestone: partial.milestone ?? null,
  state: partial.state ?? 'open',
  updated_at: partial.updated_at ?? FIXED_TIME,
  assignees: partial.assignees ?? [],
  ...authorOf(partial),
});

export const prRow = (partial: ForgeState['prs'][number], repo: string): RestPrRow & Required<Pick<RestPrRow, 'base'>> => ({
  number: partial.number,
  title: partial.title,
  body: paddedBody(partial.body, partial.body_pad_bytes),
  head: partial.head ?? { ref: `branch-${partial.number}`, sha: shaOf(`pr-${partial.number}`), repo: { full_name: repo } },
  base: partial.base ?? { ref: 'main', repo: { full_name: repo } },
  draft: partial.draft ?? false,
  created_at: partial.created_at ?? FIXED_TIME,
  updated_at: partial.updated_at ?? FIXED_TIME,
  state: partial.state ?? 'open',
  merged_at: partial.merged_at ?? null,
  labels: (partial.labels ?? []).map((l) => (typeof l === 'string' ? { name: l } : l)),
  mergeable: partial.mergeable ?? null,
  ...authorOf(partial),
});

/** A pull request the forge still follows: neither closed nor merged. */
export const isOpenPr = (p: ForgeState['prs'][number]): boolean => (p.state ?? 'open') === 'open' && !p.merged_at;

export const ok = (state: ForgeState, body: unknown, write?: ForgeWrite): HandleResult => ({ state, status: 0, stdout: `${JSON.stringify(body)}\n`, stderr: '', write });

export const notFound = (state: ForgeState): HandleResult => ({ state, status: 1, stdout: '', stderr: 'gh: Not Found (HTTP 404)\n' });

export const page = <T>(rows: T[], params: URLSearchParams): T[] => {
  const perPage = Number(params.get('per_page') ?? 30);
  const index = Number(params.get('page') ?? 1);
  return rows.slice((index - 1) * perPage, index * perPage);
};

export const wantedState = (params: URLSearchParams, rowState: string): boolean => {
  const wanted = params.get('state') ?? 'open';
  return wanted === 'all' || wanted === rowState;
};

export const nextNumber = (state: ForgeState): number => Math.max(0, ...state.issues.map((i) => i.number), ...state.prs.map((p) => p.number)) + 1;

export const labelNames = (row: { labels?: Array<{ name: string } | string> }): string[] => (row.labels ?? []).map((l) => (typeof l === 'string' ? l : l.name));

export const markPrMerged = (state: ForgeState, prIndex: number, baseSha?: string): ForgeState => {
  const target = prRow(state.prs[prIndex], state.repo);
  const closed = (target.base?.ref ?? 'main') === 'main' ? closedIssues(target.body ?? '') : [];
  return {
    ...state,
    issues: state.issues.map((i) => (closed.includes(i.number) ? { ...i, state: 'closed' } : i)),
    prs: state.prs.map((p, n) => (n === prIndex ? { ...p, state: 'closed', merged_at: FIXED_TIME, ...(baseSha ? { base_sha_at_merge: baseSha } : {}) } : p)),
  };
};

/** Open PRs whose branch the origin moved get its commit as their head, as a forge follows a pushed branch; `state`
 *  itself when none moved, so a read stays a read. */
export const followHeads = (state: ForgeState, ctx: ForgeContext): ForgeState => {
  if (!ctx.headSha) return state;
  let moved = false;
  const prs = state.prs.map((p) => {
    const sha = p.head && isOpenPr(p) ? ctx.headSha?.(p.head.ref) : undefined;
    if (!sha || !p.head || sha === p.head.sha) return p;
    moved = true;
    return { ...p, head: { ...p.head, sha } };
  });
  return moved ? { ...state, prs } : state;
};
