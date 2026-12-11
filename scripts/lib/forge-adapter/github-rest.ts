import { isNotFound, runGhApi, runGhApiAsync, runGhApiRestJson, runGhApiRestJsonAsync } from './cli.ts';
import { repoPathFromOrigin } from '../forge-detection.ts';
import type { ForgeCheck, ForgeIssue, ForgePr, IssueListFilter, PrChangeBaseResult, PrUpdateBranchResult } from './types.ts';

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
  updated_at?: string | null;
  assignees?: Array<{ login: string }> | null;
  pull_request?: unknown;
};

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
  labels?: Array<{ name: string } | string>;
  mergeable?: boolean | null;
};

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
 * Producer key of each check suite, by suite id, for `withoutSupersededRuns`. Only a `pull_request` or
 * `pull_request_target` run listing exactly one PR yields a key (workflow id, event, branch, PR number,
 * base ref); any other event,
 * a missing field, or a `pull_requests` list that is empty, longer or malformed yields none, and a suite
 * claimed by two different keys is dropped.
 */
export const suiteProducers = (payload: unknown): Map<number, string> => {
  const runs = (payload as RestWorkflowRuns | null)?.workflow_runs;
  if (!Array.isArray(runs)) throw new Error('runs payload must be an object with a workflow_runs array');
  const producers = new Map<number, string>();
  const ambiguous = new Set<number>();
  for (const { check_suite_id: suite, workflow_id: workflow, event, head_branch: branch, pull_requests: prs } of runs) {
    if (typeof suite !== 'number' || typeof workflow !== 'number' || (event !== 'pull_request' && event !== 'pull_request_target') || typeof branch !== 'string') continue;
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

export const mapRestIssue = (row: RestIssueRow): ForgeIssue => ({
  number: row.number,
  title: row.title,
  body: row.body ?? '',
  labels: row.labels.map((l) => ({ name: typeof l === 'string' ? l : l.name })),
  milestone: row.milestone ? { title: row.milestone.title } : null,
  state: row.state.toLowerCase() === 'closed' ? 'CLOSED' : 'OPEN',
  ...(row.assignees ? { assignees: row.assignees.map((a) => a.login) } : {}),
  ...(row.updated_at ? { updatedAt: row.updated_at } : {}),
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
  baseRefName: row.base?.ref,
  headRepoIsFork: isForkHead(row),
  draft: row.draft,
  createdAt: row.created_at,
  ...(row.updated_at ? { updatedAt: row.updated_at } : {}),
  state: row.merged_at ? 'MERGED' : row.state.toLowerCase() === 'closed' ? 'CLOSED' : 'OPEN',
  mergedAt: row.merged_at,
  labels: row.labels?.map((l) => (typeof l === 'string' ? l : l.name)),
  mergeable: row.mergeable,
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

/** Reads pages until `limit` rows are kept or a short page ends the list. */
const listPaged = <Row, Out>(
  endpoint: string,
  params: Record<string, string | number | undefined>,
  limit: number,
  keep: (row: Row) => Out | null,
): Out[] => {
  const out: Out[] = [];
  for (let page = 1; out.length < limit; page++) {
    const rows = runGhApiRestJson<Row[]>('GET', `${endpoint}?${query({ ...params, per_page: PAGE_SIZE, page })}`);
    for (const row of rows) {
      const kept = keep(row);
      if (kept !== null && out.length < limit) out.push(kept);
    }
    if (rows.length < PAGE_SIZE) break;
  }
  return out;
};

/** The issues endpoint also returns pull requests; they are dropped. Milestone is matched by title. */
export const listIssues = (repo: string, filter: IssueListFilter = {}): ForgeIssue[] =>
  listPaged<RestIssueRow, ForgeIssue>(
    `repos/${repo}/issues`,
    { state: filter.state ?? 'open', labels: filter.labels?.join(',') },
    filter.limit ?? 200,
    (row) => {
      if (row.pull_request) return null;
      if (filter.milestone && row.milestone?.title !== filter.milestone) return null;
      return mapRestIssue(row);
    },
  );

export const viewIssue = (repo: string, number: number): RestIssueRow =>
  runGhApiRestJson<RestIssueRow>('GET', `repos/${repo}/issues/${number}`);

export const listPrs = (repo: string, state: 'open' | 'closed' | 'all' = 'open', limit = 100): ForgePr[] =>
  listPaged<RestPrRow, ForgePr>(`repos/${repo}/pulls`, { state }, limit, mapRestPr);

export const viewPr = (repo: string, number: number): ForgePr =>
  mapRestPr(runGhApiRestJson<RestPrRow>('GET', `repos/${repo}/pulls/${number}`));

/** GitHub lists at most 3000 files of a PR; a list that reaches the cap may be truncated. */
const PR_FILES_MAX_PAGES = 30;

export const listPrFiles = (repo: string, number: number): string[] => {
  const files: string[] = [];
  for (let page = 1; page <= PR_FILES_MAX_PAGES; page++) {
    const rows = runGhApiRestJson<RestPrFile[]>(
      'GET',
      `repos/${repo}/pulls/${number}/files?${query({ per_page: PAGE_SIZE, page })}`,
    );
    for (const row of rows) {
      files.push(row.filename);
      if (row.previous_filename) files.push(row.previous_filename);
    }
    if (rows.length < PAGE_SIZE) return files;
  }
  throw new Error(`PR #${number} lists ${PR_FILES_MAX_PAGES * PAGE_SIZE} files, the REST cap; its file list may be truncated`);
};

export const changePrBase = (repo: string, number: number, base: string): PrChangeBaseResult => {
  runGhApiRestJson('PATCH', `repos/${repo}/pulls/${number}`, { base });
  const actual = viewPr(repo, number).baseRefName ?? null;
  return actual === base
    ? { ok: true, base: actual }
    : { ok: false, base: actual, detail: `base is ${actual ?? 'unreadable'} after the change, expected ${base}` };
};

/** Reads the HTTP 422 reason of an update-branch refusal; any other status, or an unrecognised reason, is `FAILED`. */
export const classifyUpdateBranchFailure = (stderr: string): 'CONFLICT' | 'STALE-HEAD' | 'FAILED' => {
  if (!/HTTP 422/.test(stderr)) return 'FAILED';
  if (/merge conflict/i.test(stderr)) return 'CONFLICT';
  if (/head sha|head branch was modified/i.test(stderr)) return 'STALE-HEAD';
  return 'FAILED';
};

/** One `PUT .../update-branch` carrying `expected_head_sha`; HTTP 202 means accepted, the merge itself lands asynchronously. */
export const updatePrBranch = (repo: string, number: number, expectedHeadSha: string): PrUpdateBranchResult => {
  const result = runGhApi('PUT', `repos/${repo}/pulls/${number}/update-branch`, { expected_head_sha: expectedHeadSha });
  if (result.status === 0) return { verdict: 'UPDATED' };
  const detail = result.stderr.trim() || result.stdout.trim() || result.error?.message || 'update-branch failed';
  return { verdict: classifyUpdateBranchFailure(result.stderr), detail };
};

/** At most 1000 rows (10 pages of 100) are read per list; a read still short of its total at the cap is refused, never returned partial. */
const CHECK_PAGES_MAX = 10;

/**
 * Every row of one paged commit list. `total` reads the body's count when the endpoint's count is the
 * whole list (check runs), and ends the read once reached; otherwise only a short page ends it. A body
 * without the list, a read below the count, or a read still going at the cap throws.
 */
const listCommitPages = <Row>(
  label: string,
  endpoint: string,
  key: 'check_runs' | 'statuses',
  total?: (body: Record<string, unknown>) => number | null,
): Row[] => {
  const out: Row[] = [];
  let expected: number | null = null;
  for (let page = 1; page <= CHECK_PAGES_MAX; page++) {
    const body = runGhApiRestJson<Record<string, unknown> | null>('GET', `${endpoint}?${query({ per_page: PAGE_SIZE, page })}`);
    const rows = body?.[key];
    const count = total && body ? total(body) : null;
    if (!Array.isArray(rows) || (total && count === null)) {
      throw new Error(`${label}: page ${page} is not a { ${total ? `total_count, ${key}` : key} } body`);
    }
    out.push(...(rows as Row[]));
    expected = count;
    const done = rows.length < PAGE_SIZE || (expected !== null && out.length >= expected);
    if (done) {
      if (expected !== null && out.length < expected) throw new Error(`${label}: read ${out.length} of total_count ${expected}`);
      return out;
    }
  }
  throw new Error(`${label}: still ${out.length}${expected === null ? '' : ` of total_count ${expected}`} after ${CHECK_PAGES_MAX} pages`);
};

const integerTotal = (body: Record<string, unknown>): number | null =>
  Number.isInteger(body.total_count) && (body.total_count as number) >= 0 ? (body.total_count as number) : null;

export const listChecks = (repo: string, sha: string): ForgeCheck[] => {
  const runs = listCommitPages<RestCheckRun>(`check runs of ${sha}`, `repos/${repo}/commits/${sha}/check-runs`, 'check_runs', integerTotal);
  const statuses = listCommitPages<RestStatus>(`statuses of ${sha}`, `repos/${repo}/commits/${sha}/status`, 'statuses');
  // Producers for `withoutSupersededRuns`; without them every check run is judged on its own.
  let suites = new Map<number, string>();
  try {
    suites = suiteProducers(runGhApiRestJson('GET', `repos/${repo}/actions/runs?head_sha=${sha}&per_page=${PAGE_SIZE}`));
  } catch (error) {
    console.error(`listChecks: workflow-runs join failed (${error instanceof Error ? error.message : String(error)}); every check run is judged on its own`);
  }
  return [...runs.map((row) => mapRestCheckRun(row, suites)), ...statuses.map(mapRestStatus)];
};

/** Every `check_runs[]` row of a head, with the count they were checked against; a read short of its total throws. */
export const listCheckRunsSnapshot = (repo: string, sha: string): { check_runs: RestCheckRun[]; check_runs_total_count: number } => {
  const check_runs = listCommitPages<RestCheckRun>(`check runs of ${sha}`, `repos/${repo}/commits/${sha}/check-runs`, 'check_runs', integerTotal);
  return { check_runs, check_runs_total_count: check_runs.length };
};

/** One workflow run of `GET repos/{repo}/actions/runs?head_sha=`: the fallback when the check-runs read is forbidden. */
export type RestWorkflowRunRow = { name: string; status: string; conclusion: string | null };

/** The first page (100) of a head's workflow runs, newest first. */
export const listWorkflowRunsForSha = (repo: string, sha: string): RestWorkflowRunRow[] => {
  const body = runGhApiRestJson<{ workflow_runs?: RestWorkflowRunRow[] } | null>('GET', `repos/${repo}/actions/runs?${query({ head_sha: sha, per_page: PAGE_SIZE })}`);
  if (!Array.isArray(body?.workflow_runs)) throw new Error(`workflow runs of ${sha}: body has no workflow_runs array`);
  return body.workflow_runs.map((r) => ({ name: r.name, status: r.status, conclusion: r.conclusion ?? null }));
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

/** The committer date (ISO) of a commit. */
export const viewCommitDate = (repo: string, sha: string): string => {
  const date = runGhApiRestJson<{ commit?: { committer?: { date?: string } } } | null>('GET', `repos/${repo}/commits/${sha}`)?.commit?.committer?.date;
  if (typeof date !== 'string') throw new Error(`commit ${sha} carries no committer date`);
  return date;
};

/** The head commit sha of a branch. */
export const viewBranchHeadSha = (repo: string, branch: string): string => {
  const sha = runGhApiRestJson<{ sha?: string } | null>('GET', `repos/${repo}/commits/${branch}`)?.sha;
  if (typeof sha !== 'string' || sha === '') throw new Error(`branch ${branch} carries no sha`);
  return sha;
};

/** Removing a label the issue does not carry is not an error, matching `gh issue edit`. */
export const removeLabel = (repo: string, number: number, label: string): void => {
  const result = runGhApi('DELETE', `repos/${repo}/issues/${number}/labels/${encodeURIComponent(label)}`);
  if (result.status !== 0 && !isNotFound(result)) {
    throw new Error(result.stderr.trim() || `removing label ${label} from #${number} failed`);
  }
};

/** Async counterpart to `listPaged`: reads pages until `limit` rows are kept or a short page ends the list. */
export const listPagedAsync = async <Row, Out>(
  endpoint: string,
  params: Record<string, string | number | undefined>,
  limit: number,
  keep: (row: Row) => Out | null,
): Promise<Out[]> => {
  const out: Out[] = [];
  for (let page = 1; out.length < limit; page++) {
    const rows = await runGhApiRestJsonAsync<Row[]>('GET', `${endpoint}?${query({ ...params, per_page: PAGE_SIZE, page })}`);
    for (const row of rows) {
      const kept = keep(row);
      if (kept !== null && out.length < limit) out.push(kept);
    }
    if (rows.length < PAGE_SIZE) break;
  }
  return out;
};

/** Async counterpart to `listIssues`. */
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

export const viewPrAsync = async (repo: string, number: number): Promise<ForgePr> =>
  mapRestPr(await runGhApiRestJsonAsync<RestPrRow>('GET', `repos/${repo}/pulls/${number}`));

export const listPrFilesAsync = async (repo: string, number: number): Promise<string[]> => {
  const files: string[] = [];
  for (let page = 1; page <= PR_FILES_MAX_PAGES; page++) {
    const rows = await runGhApiRestJsonAsync<RestPrFile[]>(
      'GET',
      `repos/${repo}/pulls/${number}/files?${query({ per_page: PAGE_SIZE, page })}`,
    );
    for (const row of rows) {
      files.push(row.filename);
      if (row.previous_filename) files.push(row.previous_filename);
    }
    if (rows.length < PAGE_SIZE) return files;
  }
  throw new Error(`PR #${number} lists ${PR_FILES_MAX_PAGES * PAGE_SIZE} files, the REST cap; its file list may be truncated`);
};

export const changePrBaseAsync = async (repo: string, number: number, base: string): Promise<PrChangeBaseResult> => {
  await runGhApiRestJsonAsync('PATCH', `repos/${repo}/pulls/${number}`, { base });
  const actual = (await viewPrAsync(repo, number)).baseRefName ?? null;
  return actual === base
    ? { ok: true, base: actual }
    : { ok: false, base: actual, detail: `base is ${actual ?? 'unreadable'} after the change, expected ${base}` };
};

export const updatePrBranchAsync = async (
  repo: string,
  number: number,
  expectedHeadSha: string,
): Promise<PrUpdateBranchResult> => {
  const result = await runGhApiAsync('PUT', `repos/${repo}/pulls/${number}/update-branch`, {
    expected_head_sha: expectedHeadSha,
  });
  if (result.status === 0) return { verdict: 'UPDATED' };
  const detail = result.stderr.trim() || result.stdout.trim() || result.error?.message || 'update-branch failed';
  return { verdict: classifyUpdateBranchFailure(result.stderr), detail };
};

const listCommitPagesAsync = async <Row>(
  label: string,
  endpoint: string,
  key: 'check_runs' | 'statuses',
  total?: (body: Record<string, unknown>) => number | null,
): Promise<Row[]> => {
  const out: Row[] = [];
  let expected: number | null = null;
  for (let page = 1; page <= CHECK_PAGES_MAX; page++) {
    const body = await runGhApiRestJsonAsync<Record<string, unknown> | null>(
      'GET',
      `${endpoint}?${query({ per_page: PAGE_SIZE, page })}`,
    );
    const rows = body?.[key];
    const count = total && body ? total(body) : null;
    if (!Array.isArray(rows) || (total && count === null)) {
      throw new Error(`${label}: page ${page} is not a { ${total ? `total_count, ${key}` : key} } body`);
    }
    out.push(...(rows as Row[]));
    expected = count;
    const done = rows.length < PAGE_SIZE || (expected !== null && out.length >= expected);
    if (done) {
      if (expected !== null && out.length < expected) throw new Error(`${label}: read ${out.length} of total_count ${expected}`);
      return out;
    }
  }
  throw new Error(`${label}: still ${out.length}${expected === null ? '' : ` of total_count ${expected}`} after ${CHECK_PAGES_MAX} pages`);
};

export const listChecksAsync = async (repo: string, sha: string): Promise<ForgeCheck[]> => {
  const runs = await listCommitPagesAsync<RestCheckRun>(
    `check runs of ${sha}`,
    `repos/${repo}/commits/${sha}/check-runs`,
    'check_runs',
    integerTotal,
  );
  const statuses = await listCommitPagesAsync<RestStatus>(
    `statuses of ${sha}`,
    `repos/${repo}/commits/${sha}/status`,
    'statuses',
  );
  let suites = new Map<number, string>();
  try {
    suites = suiteProducers(await runGhApiRestJsonAsync('GET', `repos/${repo}/actions/runs?head_sha=${sha}&per_page=${PAGE_SIZE}`));
  } catch (error) {
    console.error(`listChecks: workflow-runs join failed (${error instanceof Error ? error.message : String(error)}); every check run is judged on its own`);
  }
  return [...runs.map((row) => mapRestCheckRun(row, suites)), ...statuses.map(mapRestStatus)];
};

/** Async counterpart to `removeLabel`. */
export const removeLabelAsync = async (repo: string, number: number, label: string): Promise<void> => {
  const result = await runGhApiAsync('DELETE', `repos/${repo}/issues/${number}/labels/${encodeURIComponent(label)}`);
  if (result.status !== 0 && !isNotFound(result)) {
    throw new Error(result.stderr.trim() || `removing label ${label} from #${number} failed`);
  }
};

/** `owner/name` from a GitHub remote URL (https or ssh), or null: `repoPathFromOrigin` with a GitHub host and exactly two segments. */
export const repoSlugFromOrigin = (url: string | null): string | null => {
  const parsed = repoPathFromOrigin(url);
  if (!parsed || !/(^|\.)github\.com(:\d+)?$/i.test(parsed.host)) return null;
  return parsed.path.split('/').length === 2 ? parsed.path : null;
};
