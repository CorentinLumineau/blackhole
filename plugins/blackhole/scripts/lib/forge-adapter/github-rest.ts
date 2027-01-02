import { isNotFound, runGhApi, runGhApiAsync, runGhApiRestJson, runGhApiRestJsonAsync, type GhSpawnResult } from './cli.ts';
import { repoPathFromOrigin } from '../forge-detection.ts';
import { sizeFacts, type ForgeCheck, type ForgeIssue, type ForgePr, type IssueComment, type IssueListFilter, type PrChangeBaseResult, type PrUpdateBranchResult } from './types.ts';

// GitHub REST rows and their mapping to the forge types (ADR-048). Pure mappers are exported so
// any channel that already holds REST-shaped JSON (an MCP tool result saved to a file, a fixture)
// maps through the same code as a live `gh api` call.

export type RestIssueRow = {
  number: number;
  title: string;
  body: string | null;
  labels: Array<{ name: string } | string>;
  milestone: { title: string } | null;
  state: string;
  closed_at?: string | null;
  state_reason?: string | null;
  updated_at?: string | null;
  assignees?: Array<{ login: string }> | null;
  pull_request?: unknown;
} & RestAuthored;

type RestAuthored = { user?: { login?: string } | null; author_association?: string | null };

export type RestPrRow = {
  number: number;
  title: string;
  body: string | null;
  head: { ref: string; sha: string; repo?: { full_name: string } | null };
  base?: { ref: string; repo?: { full_name: string } | null };
  draft?: boolean;
  created_at?: string | null;
  updated_at?: string | null;
  state: string;
  merged_at: string | null;
  closed_at?: string | null;
  labels?: Array<{ name: string } | string>;
  mergeable?: boolean | null;
  additions?: number;
  deletions?: number;
  changed_files?: number;
} & RestAuthored;

export type RestPrFile = { filename: string; previous_filename?: string };

/**
 * One `check_runs[]` row of `GET repos/{repo}/commits/{sha}/check-runs` (or the same row from an MCP
 * tool). `id` and `check_suite.id` are server-assigned; `started_at` is null or the zero time while
 * the run is queued.
 */
export type RestCheckRun = {
  id?: number;
  name: string;
  status: string;
  conclusion: string | null;
  started_at?: string | null;
  check_suite?: { id?: number } | null;
};
export type RestStatus = { context: string; state: string };

/** `GET repos/{repo}/actions/runs?head_sha=<sha>&per_page=100`: the part that names a suite's producer. */
export type RestWorkflowRuns = {
  workflow_runs: Array<{
    check_suite_id?: number;
    workflow_id?: number;
    event?: string;
    head_branch?: string | null;
    pull_requests?: Array<{ number?: number; base?: { ref?: string } | null }> | null;
  }>;
};

/**
 * Producer key of each check suite, by suite id, for `withoutSupersededRuns`. A `pull_request` or
 * `pull_request_target` run listing exactly one PR yields a key (workflow id, event, branch, PR number,
 * base ref); so does a `push` run listing no PR (workflow id, event, branch), the target-branch tip,
 * whose runs share one head sha because the runs payload is read by sha. Any other event, a missing
 * field, or a `pull_requests` list that is longer or malformed yields none, and a suite claimed by two
 * different keys is dropped.
 */
export const suiteProducers = (payload: unknown): Map<number, string> => {
  const runs = (payload as RestWorkflowRuns | null)?.workflow_runs;
  if (!Array.isArray(runs)) throw new Error('runs payload must be an object with a workflow_runs array');
  const producers = new Map<number, string>();
  const ambiguous = new Set<number>();
  for (const { check_suite_id: suite, workflow_id: workflow, event, head_branch: branch, pull_requests: prs } of runs) {
    if (typeof suite !== 'number' || typeof workflow !== 'number' || typeof branch !== 'string') continue;
    if (event === 'push' && Array.isArray(prs) && prs.length === 0) {
      const tipKey = `actions:${workflow}:push:${branch}`;
      if (producers.has(suite) && producers.get(suite) !== tipKey) ambiguous.add(suite);
      producers.set(suite, tipKey);
      continue;
    }
    if (event !== 'pull_request' && event !== 'pull_request_target') continue;
    if (!Array.isArray(prs) || prs.length !== 1) continue;
    const number = prs[0]?.number;
    const base = prs[0]?.base?.ref;
    if (typeof number !== 'number' || typeof base !== 'string') continue;
    const key = `actions:${workflow}:${event}:${branch}:${number}:${base}`;
    if (producers.has(suite) && producers.get(suite) !== key) ambiguous.add(suite);
    producers.set(suite, key);
  }
  for (const suite of ambiguous) producers.delete(suite);
  return producers;
};

const PAGE_SIZE = 100;

const authorFacts = (row: RestAuthored): Pick<ForgeIssue, 'author' | 'authorAssociation'> => ({
  ...(row.user?.login ? { author: { login: row.user.login } } : {}),
  ...(row.author_association ? { authorAssociation: row.author_association } : {}),
});

export const mapRestIssue = (row: RestIssueRow): ForgeIssue => ({
  number: row.number,
  title: row.title,
  body: row.body ?? '',
  labels: row.labels.map((l) => ({ name: typeof l === 'string' ? l : l.name })),
  milestone: row.milestone ? { title: row.milestone.title } : null,
  state: row.state.toLowerCase() === 'closed' ? 'CLOSED' : 'OPEN',
  ...(row.pull_request ? { pullRequest: true } : {}),
  ...(row.assignees ? { assignees: row.assignees.map((a) => a.login) } : {}),
  ...(row.updated_at ? { updatedAt: row.updated_at } : {}),
  ...(row.closed_at ? { closedAt: row.closed_at } : {}),
  ...(row.state_reason ? { stateReason: row.state_reason } : {}),
  ...authorFacts(row),
});

/** A deleted fork reads as `head.repo: null`; it is a fork all the same. Unknown without a base repo. */
const isForkHead = (row: RestPrRow): boolean | undefined => {
  const baseRepo = row.base?.repo?.full_name;
  if (!baseRepo || row.head.repo === undefined) return undefined;
  return row.head.repo === null || row.head.repo.full_name !== baseRepo;
};

export const mapRestPr = (row: RestPrRow): ForgePr => ({
  number: row.number,
  title: row.title,
  body: row.body ?? '',
  headRefName: row.head.ref,
  headRefOid: row.head.sha,
  headRepo: row.head.repo?.full_name,
  baseRefName: row.base?.ref,
  headRepoIsFork: isForkHead(row),
  ...authorFacts(row),
  draft: row.draft,
  createdAt: row.created_at,
  ...(row.updated_at ? { updatedAt: row.updated_at } : {}),
  state: row.merged_at ? 'MERGED' : row.state.toLowerCase() === 'closed' ? 'CLOSED' : 'OPEN',
  mergedAt: row.merged_at,
  ...(row.closed_at ? { closedAt: row.closed_at } : {}),
  labels: row.labels?.map((l) => (typeof l === 'string' ? l : l.name)),
  mergeable: row.mergeable,
  ...sizeFacts(row.additions, row.deletions, row.changed_files),
});

/**
 * Maps a REST check run to a `ForgeCheck`: status and conclusion upper-cased, `runId`, `suiteId` and
 * `startedAt` copied when present. `suites` is the `suiteProducers` map; `producer` is set only when
 * the run's suite is in it, so without it the run is judged on its own.
 */
export const mapRestCheckRun = (row: RestCheckRun, suites?: Map<number, string>): ForgeCheck => {
  const suite = row.check_suite?.id;
  const producer = typeof suite === 'number' ? suites?.get(suite) : undefined;
  return {
    name: row.name,
    status: row.status === 'in_progress' ? 'IN_PROGRESS' : row.status === 'completed' ? 'COMPLETED' : 'QUEUED',
    conclusion: row.conclusion ? (row.conclusion.toUpperCase() as ForgeCheck['conclusion']) : null,
    ...(row.started_at ? { startedAt: row.started_at } : {}),
    ...(typeof row.id === 'number' ? { runId: row.id } : {}),
    ...(typeof suite === 'number' ? { suiteId: suite } : {}),
    ...(producer ? { producer } : {}),
  };
};

/** Legacy commit statuses, which `gh pr checks` also lists next to check runs. */
export const mapRestStatus = (row: RestStatus): ForgeCheck => {
  if (row.state === 'pending') return { name: row.context, status: 'QUEUED', conclusion: null };
  return { name: row.context, status: 'COMPLETED', conclusion: row.state === 'success' ? 'SUCCESS' : 'FAILURE' };
};

const query = (params: Record<string, string | number | undefined>): string =>
  Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== '')
    .map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`)
    .join('&');

/** Keeps the wanted rows of one page into `out` (up to `limit`); true when the page was short, so the list has ended. */
const takePage = <Row, Out>(rows: Row[], out: Out[], limit: number, keep: (row: Row) => Out | null): boolean => {
  for (const row of rows) {
    const kept = keep(row);
    if (kept !== null && out.length < limit) out.push(kept);
  }
  return rows.length < PAGE_SIZE;
};

const pagedPath = (endpoint: string, params: Record<string, string | number | undefined>, page: number): string =>
  `${endpoint}?${query({ ...params, per_page: PAGE_SIZE, page })}`;

/** Reads pages until `limit` rows are kept or a short page ends the list. */
const listPaged = <Row, Out>(
  endpoint: string,
  params: Record<string, string | number | undefined>,
  limit: number,
  keep: (row: Row) => Out | null,
): Out[] => {
  const out: Out[] = [];
  for (let page = 1; out.length < limit; page++) {
    if (takePage(runGhApiRestJson<Row[]>('GET', pagedPath(endpoint, params, page)), out, limit, keep)) break;
  }
  return out;
};

export const viewIssue = (repo: string, number: number): RestIssueRow =>
  runGhApiRestJson<RestIssueRow>('GET', `repos/${repo}/issues/${number}`);

export const listPrs = (repo: string, state: 'open' | 'closed' | 'all' = 'open', limit = 100): ForgePr[] =>
  listPaged<RestPrRow, ForgePr>(`repos/${repo}/pulls`, { state }, limit, mapRestPr);

export const viewPr = (repo: string, number: number): ForgePr =>
  mapRestPr(runGhApiRestJson<RestPrRow>('GET', `repos/${repo}/pulls/${number}`));

/** GitHub lists at most 3000 files of a PR; a list that reaches the cap may be truncated. */
const PR_FILES_MAX_PAGES = 30;

const prFilesPath = (repo: string, number: number, page: number): string =>
  `repos/${repo}/pulls/${number}/files?${query({ per_page: PAGE_SIZE, page })}`;

/** Adds the paths of one page of PR files (a rename lists both names); true when the page was short. */
const takePrFiles = (rows: RestPrFile[], files: string[]): boolean => {
  for (const row of rows) {
    files.push(row.filename);
    if (row.previous_filename) files.push(row.previous_filename);
  }
  return rows.length < PAGE_SIZE;
};

const prFilesTruncated = (number: number): Error =>
  new Error(`PR #${number} lists ${PR_FILES_MAX_PAGES * PAGE_SIZE} files, the REST cap; its file list may be truncated`);

const baseChangeResult = (actual: string | null, base: string): PrChangeBaseResult =>
  actual === base
    ? { ok: true, base: actual }
    : { ok: false, base: actual, detail: `base is ${actual ?? 'unreadable'} after the change, expected ${base}` };

/** Blocking: `scripts/stack-repair.ts` is a synchronous call chain. */
export const changePrBase = (repo: string, number: number, base: string): PrChangeBaseResult => {
  runGhApiRestJson('PATCH', `repos/${repo}/pulls/${number}`, { base });
  return baseChangeResult(viewPr(repo, number).baseRefName ?? null, base);
};

/** Reads the HTTP 422 reason of an update-branch refusal; any other status, or an unrecognised reason, is `FAILED`. */
export const classifyUpdateBranchFailure = (stderr: string): 'CONFLICT' | 'STALE-HEAD' | 'FAILED' => {
  if (!/HTTP 422/.test(stderr)) return 'FAILED';
  if (/merge conflict/i.test(stderr)) return 'CONFLICT';
  if (/head sha|head branch was modified/i.test(stderr)) return 'STALE-HEAD';
  return 'FAILED';
};

const updateBranchPath = (repo: string, number: number): string => `repos/${repo}/pulls/${number}/update-branch`;

const updateBranchResult = (result: GhSpawnResult): PrUpdateBranchResult => {
  if (result.status === 0) return { verdict: 'UPDATED' };
  const detail = result.stderr.trim() || result.stdout.trim() || result.error?.message || 'update-branch failed';
  return { verdict: classifyUpdateBranchFailure(result.stderr), detail };
};

/** One `PUT .../update-branch` carrying `expected_head_sha`; HTTP 202 means accepted, the merge itself lands asynchronously. Blocking: `scripts/merge-train.ts` is a synchronous call chain. */
export const updatePrBranch = (repo: string, number: number, expectedHeadSha: string): PrUpdateBranchResult =>
  updateBranchResult(runGhApi('PUT', updateBranchPath(repo, number), { expected_head_sha: expectedHeadSha }));

/** At most 5000 rows (50 pages of 100) are read per list, as a busy default-branch tip carries well over 1000 check runs; a read still short of its total at the cap is refused, never returned partial. */
const CHECK_PAGES_MAX = 50;

type CommitPagesSpec = {
  label: string;
  endpoint: string;
  key: 'check_runs' | 'statuses';
  total?: (body: Record<string, unknown>) => number | null;
};

const commitPagePath = (spec: CommitPagesSpec, page: number): string => `${spec.endpoint}?${query({ per_page: PAGE_SIZE, page })}`;

/**
 * Adds one page of a commit list to `out`; true when the read is complete. `spec.total` reads the
 * body's count when the endpoint's count is the whole list (check runs), and ends the read once
 * reached; otherwise only a short page ends it. A body without the list, or a read below the count,
 * throws.
 */
const takeCommitPage = <Row>(spec: CommitPagesSpec, out: Row[], body: Record<string, unknown> | null, page: number): boolean => {
  const rows = body?.[spec.key];
  const count = spec.total && body ? spec.total(body) : null;
  if (!Array.isArray(rows) || (spec.total && count === null)) {
    throw new Error(`${spec.label}: page ${page} is not a { ${spec.total ? `total_count, ${spec.key}` : spec.key} } body`);
  }
  out.push(...(rows as Row[]));
  if (rows.length < PAGE_SIZE || (count !== null && out.length >= count)) {
    if (count !== null && out.length < count) throw new Error(`${spec.label}: read ${out.length} of total_count ${count}`);
    return true;
  }
  return false;
};

const commitPagesOverrun = (spec: CommitPagesSpec, read: number, body: Record<string, unknown> | null): Error => {
  const count = spec.total && body ? spec.total(body) : null;
  return new Error(`${spec.label}: still ${read}${count === null ? '' : ` of total_count ${count}`} after ${CHECK_PAGES_MAX} pages`);
};

/** Every row of one paged commit list; a read still going at the cap throws. */
const listCommitPages = <Row>(spec: CommitPagesSpec): Row[] => {
  const out: Row[] = [];
  let body: Record<string, unknown> | null = null;
  for (let page = 1; page <= CHECK_PAGES_MAX; page++) {
    body = runGhApiRestJson<Record<string, unknown> | null>('GET', commitPagePath(spec, page));
    if (takeCommitPage(spec, out, body, page)) return out;
  }
  throw commitPagesOverrun(spec, out.length, body);
};

const integerTotal = (body: Record<string, unknown>): number | null =>
  Number.isInteger(body.total_count) && (body.total_count as number) >= 0 ? (body.total_count as number) : null;

const checkRunsSpec = (repo: string, sha: string): CommitPagesSpec => ({
  label: `check runs of ${sha}`,
  endpoint: `repos/${repo}/commits/${sha}/check-runs`,
  key: 'check_runs',
  total: integerTotal,
});

const statusesSpec = (repo: string, sha: string): CommitPagesSpec => ({
  label: `statuses of ${sha}`,
  endpoint: `repos/${repo}/commits/${sha}/status`,
  key: 'statuses',
});

const workflowRunsPath = (repo: string, sha: string): string => `repos/${repo}/actions/runs?head_sha=${sha}&per_page=${PAGE_SIZE}`;

/** The producers a failed workflow-runs join leaves: none, so every check run is judged on its own. */
const noProducers = (error: unknown): Map<number, string> => {
  console.error(`listChecks: workflow-runs join failed (${error instanceof Error ? error.message : String(error)}); every check run is judged on its own`);
  return new Map();
};

const joinChecks = (runs: RestCheckRun[], statuses: RestStatus[], suites: Map<number, string>): ForgeCheck[] => [
  ...runs.map((row) => mapRestCheckRun(row, suites)),
  ...statuses.map(mapRestStatus),
];

/**
 * GitHub serves a commit's check runs from its 1000 most recent check suites only, and `total_count`
 * is not known to count the omitted ones. A list this long is therefore accepted only once the
 * commit's suite count is within the limit; suites without runs count, so the rows cannot tell.
 */
const CHECK_SUITES_MAX = 1000;

const checkSuitesPath = (repo: string, sha: string): string => `repos/${repo}/commits/${sha}/check-suites?per_page=1`;

const assertEverySuiteServed = (sha: string, body: Record<string, unknown> | null): void => {
  const count = body ? integerTotal(body) : null;
  if (count === null) throw new Error(`check suites of ${sha}: body has no total_count`);
  if (count > CHECK_SUITES_MAX) {
    throw new Error(`check runs of ${sha}: ${count} check suites, over the REST limit of ${CHECK_SUITES_MAX}; older runs may be missing`);
  }
};

const listCheckRuns = (repo: string, sha: string): RestCheckRun[] => {
  const runs = listCommitPages<RestCheckRun>(checkRunsSpec(repo, sha));
  if (runs.length >= CHECK_SUITES_MAX) assertEverySuiteServed(sha, runGhApiRestJson('GET', checkSuitesPath(repo, sha)));
  return runs;
};

/** Every `check_runs[]` row of a head, with the count they were checked against; a read short of its total, or past the suite limit, throws. */
export const listCheckRunsSnapshot = (repo: string, sha: string): { check_runs: RestCheckRun[]; check_runs_total_count: number } => {
  const check_runs = listCheckRuns(repo, sha);
  return { check_runs, check_runs_total_count: check_runs.length };
};

/** One workflow run of `GET repos/{repo}/actions/runs?head_sha=`: the fallback when the check-runs read is forbidden. */
export type RestWorkflowRunRow = { name: string; status: string; conclusion: string | null; id?: number; run_started_at?: string | null } & RestWorkflowRuns['workflow_runs'][number];

const workflowRunsForShaPath = (repo: string, sha: string): string =>
  `repos/${repo}/actions/runs?${query({ head_sha: sha, per_page: PAGE_SIZE })}`;

const mapWorkflowRunsForSha = (body: { workflow_runs?: RestWorkflowRunRow[] } | null, sha: string): RestWorkflowRunRow[] => {
  if (!Array.isArray(body?.workflow_runs)) throw new Error(`workflow runs of ${sha}: body has no workflow_runs array`);
  // The producer fields ride along for `suiteProducers`.
  return body.workflow_runs.map(({ id, name, status, conclusion, run_started_at, check_suite_id, workflow_id, event, head_branch, pull_requests }) => ({
    id, name, status, conclusion: conclusion ?? null, run_started_at, check_suite_id, workflow_id, event, head_branch, pull_requests,
  }));
};

/** The first page (100) of a head's workflow runs, newest first. */
export const listWorkflowRunsForSha = (repo: string, sha: string): RestWorkflowRunRow[] =>
  mapWorkflowRunsForSha(runGhApiRestJson<{ workflow_runs?: RestWorkflowRunRow[] } | null>('GET', workflowRunsForShaPath(repo, sha)), sha);

export type RestRunJob = { name: string; status: string; conclusion: string | null };

/** The jobs of a workflow run's latest attempt; a read short of its total throws. */
export const listRunJobs = (repo: string, runId: number): RestRunJob[] => {
  const body = runGhApiRestJson<{ total_count?: number; jobs?: RestRunJob[] } | null>('GET', `repos/${repo}/actions/runs/${runId}/jobs?${query({ per_page: PAGE_SIZE })}`);
  if (!Array.isArray(body?.jobs) || (body.total_count ?? 0) > body.jobs.length) throw new Error(`jobs of run ${runId}: body has no complete jobs array`);
  return body.jobs.map(({ name, status, conclusion }) => ({ name, status, conclusion: conclusion ?? null }));
};

export type LabelEvent = { label: string; created_at: string };

/** Every `labeled` event of an issue or PR (up to 1000), oldest first. */
export const listLabelEvents = (repo: string, number: number): LabelEvent[] =>
  listPaged<{ event: string; label?: { name: string } | null; created_at: string }, LabelEvent>(
    `repos/${repo}/issues/${number}/events`,
    {},
    1000,
    (row) => (row.event === 'labeled' && row.label ? { label: row.label.name, created_at: row.created_at } : null),
  );

const COMMENTS_LIMIT = 3000;

/** The fields of a GitHub REST comment row that `toIssueComment` reads. */
export type GithubCommentRow = { id: number; body?: string | null; created_at?: string | null; author_association?: string | null; user?: { login?: string } | null };

/** A REST comment row as an `IssueComment`; `authorLogin` is left out when the row names no user. */
export const toIssueComment = (c: GithubCommentRow): IssueComment => ({
  id: c.id,
  body: c.body ?? '',
  createdAt: c.created_at ?? null,
  authorAssociation: c.author_association ?? null,
  ...(c.user?.login ? { authorLogin: c.user.login } : {}),
});

/** Every comment of an issue or pull request, oldest first. Blocking. Throws at the limit: the newest comments would be missing. */
export const listIssueComments = (repo: string, number: number): IssueComment[] => {
  const comments = listPaged<GithubCommentRow, IssueComment>(`repos/${repo}/issues/${number}/comments`, {}, COMMENTS_LIMIT, toIssueComment);
  if (comments.length >= COMMENTS_LIMIT) throw new Error(`#${number} has ${COMMENTS_LIMIT} comments or more, so the newest are not read`);
  return comments;
};

/** The newest update of a branch, as the forge recorded it. */
export const headArrivalPath = (repo: string, ref: string): string => `repos/${repo}/activity?${query({ ref: `refs/heads/${ref}`, direction: 'desc', per_page: 1 })}`;

/**
 * When `sha` became the head of branch `ref`, read from a `headArrivalPath` body. A commit's own dates
 * are chosen by whoever writes it, so only this server-side time says whether something happened after
 * the head was in place. Throws unless the newest update of that branch set exactly `sha`.
 */
export const headArrivalTime = (body: unknown, ref: string, sha: string): string => {
  const [latest] = (Array.isArray(body) ? body : []) as Array<{ ref?: string; after?: string; timestamp?: string }>;
  const { timestamp } = latest ?? {};
  if (latest?.ref !== `refs/heads/${ref}` || latest.after !== sha || typeof timestamp !== 'string' || Number.isNaN(Date.parse(timestamp))) {
    throw new Error(`the arrival of ${sha} on ${ref} is not shown by the branch activity`);
  }
  return timestamp;
};

export const viewHeadArrivalTime = (repo: string, ref: string, sha: string): string =>
  headArrivalTime(runGhApiRestJson('GET', headArrivalPath(repo, ref)), ref, sha);

/** The head commit sha of a branch. */
export const viewBranchHeadSha = (repo: string, branch: string): string => {
  const sha = runGhApiRestJson<{ sha?: string } | null>('GET', `repos/${repo}/commits/${branch}`)?.sha;
  if (typeof sha !== 'string' || sha === '') throw new Error(`branch ${branch} carries no sha`);
  return sha;
};

/** GitHub caps a single commit's `files` array at 300 entries; a list that long may be truncated. */
const COMMIT_FILES_CAP = 300;

export type CommitSummary = {
  sha: string;
  files: string[];
  parentShas: string[];
  filesTruncated: boolean;
};

/** Reads a commit's touched file paths (including rename origins) and parent SHAs. */
export const viewCommitSummary = (repo: string, sha: string): CommitSummary => {
  const body = runGhApiRestJson<{
    sha?: string;
    files?: Array<{ filename?: string; previous_filename?: string }>;
    parents?: Array<{ sha?: string }>;
  } | null>('GET', `repos/${repo}/commits/${sha}`);
  if (typeof body?.sha !== 'string' || body.sha === '') throw new Error(`commit ${sha} carries no sha`);
  const rawFiles = Array.isArray(body.files) ? body.files : [];
  const files: string[] = [];
  for (const f of rawFiles) {
    if (typeof f.filename === 'string' && f.filename !== '') files.push(f.filename);
    if (typeof f.previous_filename === 'string' && f.previous_filename !== '') files.push(f.previous_filename);
  }
  const parentShas = (Array.isArray(body.parents) ? body.parents : [])
    .map((p) => p?.sha)
    .filter((s): s is string => typeof s === 'string' && s !== '');
  return { sha: body.sha, files, parentShas, filesTruncated: rawFiles.length >= COMMIT_FILES_CAP };
};

/** Removing a label the issue does not carry is not an error, matching `gh issue edit`. */
const checkLabelRemoval = (result: GhSpawnResult, number: number, label: string): void => {
  if (result.status !== 0 && !isNotFound(result)) {
    throw new Error(result.stderr.trim() || `removing label ${label} from #${number} failed`);
  }
};

const labelPath = (repo: string, number: number, label: string): string => `repos/${repo}/issues/${number}/labels/${encodeURIComponent(label)}`;

/** Async counterpart to `listPaged`. */
const listPagedAsync = async <Row, Out>(
  endpoint: string,
  params: Record<string, string | number | undefined>,
  limit: number,
  keep: (row: Row) => Out | null,
): Promise<Out[]> => {
  const out: Out[] = [];
  for (let page = 1; out.length < limit; page++) {
    if (takePage(await runGhApiRestJsonAsync<Row[]>('GET', pagedPath(endpoint, params, page)), out, limit, keep)) break;
  }
  return out;
};

const WHOLE_LIST_PAGES_MAX = 50;

/** A whole list. Throws past the page cap, because callers read what they get as complete. */
export const listAllPagedAsync = async <Row, Out>(endpoint: string, keep: (row: Row) => Out | null): Promise<Out[]> => {
  const out: Out[] = [];
  for (let page = 1; page <= WHOLE_LIST_PAGES_MAX; page++) {
    if (takePage(await runGhApiRestJsonAsync<Row[]>('GET', pagedPath(endpoint, {}, page)), out, Infinity, keep)) return out;
  }
  throw new Error(`${endpoint} passed ${WHOLE_LIST_PAGES_MAX} pages`);
};

/** The issues endpoint also returns pull requests; they are dropped. Milestone is matched by title. */
export const listIssuesAsync = (repo: string, filter: IssueListFilter = {}): Promise<ForgeIssue[]> =>
  listPagedAsync<RestIssueRow, ForgeIssue>(
    `repos/${repo}/issues`,
    { state: filter.state ?? 'open', labels: filter.labels?.join(',') },
    filter.limit ?? 200,
    (row) => {
      if (row.pull_request) return null;
      if (filter.milestone && row.milestone?.title !== filter.milestone) return null;
      return mapRestIssue(row);
    },
  );

export const viewIssueAsync = (repo: string, number: number): Promise<RestIssueRow> =>
  runGhApiRestJsonAsync<RestIssueRow>('GET', `repos/${repo}/issues/${number}`);

export const listPrsAsync = (repo: string, state: 'open' | 'closed' | 'all' = 'open', limit = 100): Promise<ForgePr[]> =>
  listPagedAsync<RestPrRow, ForgePr>(`repos/${repo}/pulls`, { state }, limit, mapRestPr);

/** The closed pull requests of one head branch of the repo itself, newest first; the forge filters, so the history is not paged. */
export const listClosedPrsOfAsync = (repo: string, branch: string, limit: number): Promise<ForgePr[]> =>
  listPagedAsync<RestPrRow, ForgePr>(`repos/${repo}/pulls`, { state: 'closed', head: `${repo.split('/')[0]}:${branch}` }, limit, mapRestPr);

export const viewPrAsync = async (repo: string, number: number): Promise<ForgePr> =>
  mapRestPr(await runGhApiRestJsonAsync<RestPrRow>('GET', `repos/${repo}/pulls/${number}`));

export const listPrFilesAsync = async (repo: string, number: number): Promise<string[]> => {
  const files: string[] = [];
  for (let page = 1; page <= PR_FILES_MAX_PAGES; page++) {
    if (takePrFiles(await runGhApiRestJsonAsync<RestPrFile[]>('GET', prFilesPath(repo, number, page)), files)) return files;
  }
  throw prFilesTruncated(number);
};

export const changePrBaseAsync = async (repo: string, number: number, base: string): Promise<PrChangeBaseResult> => {
  await runGhApiRestJsonAsync('PATCH', `repos/${repo}/pulls/${number}`, { base });
  return baseChangeResult((await viewPrAsync(repo, number)).baseRefName ?? null, base);
};

export const updatePrBranchAsync = async (repo: string, number: number, expectedHeadSha: string): Promise<PrUpdateBranchResult> =>
  updateBranchResult(await runGhApiAsync('PUT', updateBranchPath(repo, number), { expected_head_sha: expectedHeadSha }));

const listCommitPagesAsync = async <Row>(spec: CommitPagesSpec): Promise<Row[]> => {
  const out: Row[] = [];
  let body: Record<string, unknown> | null = null;
  for (let page = 1; page <= CHECK_PAGES_MAX; page++) {
    body = await runGhApiRestJsonAsync<Record<string, unknown> | null>('GET', commitPagePath(spec, page));
    if (takeCommitPage(spec, out, body, page)) return out;
  }
  throw commitPagesOverrun(spec, out.length, body);
};

const listCheckRunsAsync = async (repo: string, sha: string): Promise<RestCheckRun[]> => {
  const runs = await listCommitPagesAsync<RestCheckRun>(checkRunsSpec(repo, sha));
  if (runs.length >= CHECK_SUITES_MAX) assertEverySuiteServed(sha, await runGhApiRestJsonAsync('GET', checkSuitesPath(repo, sha)));
  return runs;
};

/** Async counterpart to `listCheckRunsSnapshot`. */
export const listCheckRunsSnapshotAsync = async (repo: string, sha: string): Promise<{ check_runs: RestCheckRun[]; check_runs_total_count: number }> => {
  const check_runs = await listCheckRunsAsync(repo, sha);
  return { check_runs, check_runs_total_count: check_runs.length };
};

/** Async counterpart to `listWorkflowRunsForSha`. */
export const listWorkflowRunsForShaAsync = async (repo: string, sha: string): Promise<RestWorkflowRunRow[]> =>
  mapWorkflowRunsForSha(await runGhApiRestJsonAsync<{ workflow_runs?: RestWorkflowRunRow[] } | null>('GET', workflowRunsForShaPath(repo, sha)), sha);

/** Every check run and legacy status of a head, as `ForgeCheck` rows. */
export const listChecksAsync = async (repo: string, sha: string): Promise<ForgeCheck[]> => {
  const runs = await listCheckRunsAsync(repo, sha);
  const statuses = await listCommitPagesAsync<RestStatus>(statusesSpec(repo, sha));
  let suites: Map<number, string>;
  try {
    suites = suiteProducers(await runGhApiRestJsonAsync('GET', workflowRunsPath(repo, sha)));
  } catch (error) {
    suites = noProducers(error);
  }
  return joinChecks(runs, statuses, suites);
};

export const removeLabelAsync = async (repo: string, number: number, label: string): Promise<void> =>
  checkLabelRemoval(await runGhApiAsync('DELETE', labelPath(repo, number, label)), number, label);

/** `owner/name` from a GitHub remote URL (https or ssh), or null: `repoPathFromOrigin` with a GitHub host and exactly two segments. */
export const repoSlugFromOrigin = (url: string | null): string | null => {
  const parsed = repoPathFromOrigin(url);
  if (!parsed || !/(^|\.)github\.com(:\d+)?$/i.test(parsed.host)) return null;
  return parsed.path.split('/').length === 2 ? parsed.path : null;
};
