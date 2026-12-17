import { createHash } from 'node:crypto';
import type { RestCheckRun, RestIssueRow, RestPrRow, RestStatus } from '../forge-adapter/github-rest.ts';

// gh's `--json <fields>` output for the fake forge's porcelain `pr view|list` and `issue view|list`: an object holding
// only the named fields, keys sorted as gh's Go encoder writes them, each value in gh's shape. A field this module does
// not list, or one whose value it cannot derive from the state (`UNMODELED`), leaves the call unscripted, so a live run
// never reads a forge answer that a real gh would shape differently.

/** A field whose gh value the fake cannot derive faithfully from its state. */
export const UNMODELED = Symbol('unmodeled');

/** One file of `gh pr view --json files`. */
export type GhFile = { path: string; additions: number; deletions: number };
/** One commit of `gh pr view --json commits`; `authors` carries no GitHub login or id, as for a commit email GitHub does not link to an account. */
export type GhCommit = {
  oid: string;
  messageHeadline: string;
  messageBody: string;
  authoredDate: string;
  committedDate: string;
  authors: Array<{ email: string; id: string; login: string; name: string }>;
};

export type GhPrSource = {
  row: RestPrRow;
  repo: string;
  checkRuns: RestCheckRun[];
  statuses: RestStatus[];
  /** The PR's files and commits, read from the run's origin; undefined when they cannot be read. */
  files: () => GhFile[] | undefined;
  commits: () => GhCommit[] | undefined;
};

export type GhIssueSource = { row: RestIssueRow; repo: string };

type Field<S> = (src: S) => unknown;

/** gh's zero time, which it prints for a check run that has not completed. */
const ZERO_TIME = '0001-01-01T00:00:00Z';

/** gh's state word for a REST pull row. */
export const prStateWord = (row: { state: string; merged_at: string | null }): string => (row.merged_at ? 'MERGED' : row.state.toUpperCase());

type RestLabel = { name: string; description?: string | null; color?: string } | string;

/** gh's label object; the fake keeps no node ids, so `id` is a stable digest of the name. */
const ghLabels = (labels: RestLabel[] | undefined): Array<Record<string, string>> =>
  (labels ?? []).map((l) => {
    const label = typeof l === 'string' ? { name: l } : l;
    return { id: `LA_${createHash('sha1').update(label.name).digest('hex').slice(0, 16)}`, name: label.name, description: label.description ?? '', color: label.color ?? 'EDEDED' };
  });

// Rollup items carry their keys sorted, as gh prints them; `labels` and `files` items keep gh's own order.
const ghCheckRun = (run: RestCheckRun): Record<string, unknown> => ({
  __typename: 'CheckRun',
  completedAt: run.status === 'completed' ? (run.started_at ?? ZERO_TIME) : ZERO_TIME,
  conclusion: (run.conclusion ?? '').toUpperCase(),
  detailsUrl: '',
  name: run.name,
  startedAt: run.started_at ?? ZERO_TIME,
  status: run.status.toUpperCase(),
  workflowName: '',
});

const ghStatus = (status: RestStatus): Record<string, unknown> => ({ __typename: 'StatusContext', context: status.context, startedAt: ZERO_TIME, state: status.state.toUpperCase(), targetUrl: '' });

/** gh's `mergeable`: GitHub's REST `true`/`false`/`null` (not yet computed). */
const ghMergeable = (row: RestPrRow): string => (row.mergeable === true ? 'MERGEABLE' : row.mergeable === false ? 'CONFLICTING' : 'UNKNOWN');

/** gh's `mergeStateStatus` where the fake's state settles it on an open PR: `UNKNOWN` while mergeability is not computed
 *  (a draft included), `DRAFT` for a mergeable draft, `DIRTY` for a conflict. `CLEAN`, `BLOCKED`, `UNSTABLE`, `BEHIND`
 *  and `HAS_HOOKS` turn on branch protection and base freshness the fake does not model, a conflicting draft's status is
 *  not settled, and a closed PR's is GitHub's to report, so those stay unmodeled. */
const ghMergeStateStatus = (row: RestPrRow): unknown => {
  if (row.state !== 'open' || row.merged_at) return UNMODELED;
  if (row.mergeable == null) return 'UNKNOWN';
  if (row.draft) return row.mergeable ? 'DRAFT' : UNMODELED;
  return row.mergeable === false ? 'DIRTY' : UNMODELED;
};

const orUnmodeled = <T>(value: T | undefined): T | typeof UNMODELED => value ?? UNMODELED;

/** The `gh pr view|list --json` fields the fake renders, by gh name. */
export const PR_FIELDS: Record<string, Field<GhPrSource>> = {
  number: ({ row }) => row.number,
  title: ({ row }) => row.title,
  body: ({ row }) => row.body ?? '',
  state: ({ row }) => prStateWord(row),
  url: ({ row, repo }) => `https://github.com/${repo}/pull/${row.number}`,
  labels: ({ row }) => ghLabels(row.labels),
  headRefOid: ({ row }) => row.head.sha,
  headRefName: ({ row }) => row.head.ref,
  baseRefName: ({ row }) => row.base?.ref ?? 'main',
  isCrossRepository: ({ row, repo }) => (row.head.repo?.full_name ?? repo) !== (row.base?.repo?.full_name ?? repo),
  isDraft: ({ row }) => row.draft ?? false,
  createdAt: ({ row }) => row.created_at ?? null,
  updatedAt: ({ row }) => row.updated_at ?? null,
  mergedAt: ({ row }) => row.merged_at,
  mergeable: ({ row }) => ghMergeable(row),
  mergeStateStatus: ({ row }) => ghMergeStateStatus(row),
  statusCheckRollup: ({ checkRuns, statuses }) => [...checkRuns.map(ghCheckRun), ...statuses.map(ghStatus)],
  files: ({ files }) => orUnmodeled(files()),
  commits: ({ commits }) => orUnmodeled(commits()),
};

/** gh's milestone object, rendered only from a REST milestone that carries its number. */
const ghMilestone = (milestone: RestIssueRow['milestone']): unknown => {
  if (milestone === null) return null;
  const m = milestone as { number?: number; title: string; description?: string | null; due_on?: string | null };
  return typeof m.number === 'number' ? { number: m.number, title: m.title, description: m.description ?? '', dueOn: m.due_on ?? null } : UNMODELED;
};

/** The `gh issue view|list --json` fields the fake renders, by gh name. */
export const ISSUE_FIELDS: Record<string, Field<GhIssueSource>> = {
  number: ({ row }) => row.number,
  title: ({ row }) => row.title,
  body: ({ row }) => row.body ?? '',
  state: ({ row }) => row.state.toUpperCase(),
  url: ({ row, repo }) => `https://github.com/${repo}/issues/${row.number}`,
  labels: ({ row }) => ghLabels(row.labels),
  milestone: ({ row }) => ghMilestone(row.milestone),
  updatedAt: ({ row }) => row.updated_at ?? null,
};

/** The comma-separated `--json` list split into names, or null when one is not in `table`. */
export const jsonFields = (spec: string, table: Record<string, unknown>): string[] | null => {
  const names = spec.split(',');
  return names.every((n) => Object.hasOwn(table, n)) ? names : null;
};

/** The object gh prints for `names` of one row, keys sorted; null when a field is `UNMODELED` for this row. */
export const project = <S>(names: string[], table: Record<string, Field<S>>, src: S): Record<string, unknown> | null => {
  const out: Record<string, unknown> = {};
  for (const name of [...new Set(names)].sort()) {
    const value = table[name](src);
    if (value === UNMODELED) return null;
    out[name] = value;
  }
  return out;
};
