import type { RestCheckRun, RestIssueRow } from '../forge-adapter/github-rest.ts';
import { unscripted, type ParsedApiArgv } from './fake-forge-argv.ts';
import {
  FIXED_TIME,
  RATE_LIMIT,
  issueRow,
  labelNames,
  notFound,
  ok,
  page,
  wantedState,
  type ForgeContext,
  type ForgeState,
  type ForgeWrite,
  type HandleResult,
} from './fake-forge-state.ts';

// Table-driven REST route matcher plus repo, issue, commit, check-run, and actions route handlers.

export type RouteContext = {
  state: ForgeState;
  argv: string[];
  params: URLSearchParams;
  input: () => Record<string, unknown>;
  ctx: ForgeContext;
  segments: Record<string, string>;
};

export type RouteHandler = (rc: RouteContext) => HandleResult;

export type RouteDef = {
  method: string;
  pattern: string[];
  run: RouteHandler;
};

export const matchPattern = (pattern: string[], subpath: string[]): Record<string, string> | null => {
  if (pattern.length !== subpath.length) return null;
  const segments: Record<string, string> = {};
  for (let i = 0; i < pattern.length; i++) {
    if (pattern[i].startsWith(':')) segments[pattern[i].slice(1)] = subpath[i];
    else if (pattern[i] !== subpath[i]) return null;
  }
  return segments;
};

const findIssueIndex = (state: ForgeState, id: string): number => state.issues.findIndex((i) => i.number === Number(id));
const findPrIndex = (state: ForgeState, id: string): number => state.prs.findIndex((p) => p.number === Number(id));
const hasIssueOrPr = (state: ForgeState, id: string): boolean => findIssueIndex(state, id) >= 0 || findPrIndex(state, id) >= 0;

const listIssues: RouteHandler = ({ state, params }) => {
  const wantLabels = (params.get('labels') ?? '').split(',').filter(Boolean);
  const rows = state.issues
    .map(issueRow)
    .filter((row) => wantedState(params, row.state))
    .filter((row) => wantLabels.every((l) => labelNames(row).includes(l)));
  return ok(state, page(rows, params));
};

const getIssue: RouteHandler = ({ state, segments }) => {
  const idx = findIssueIndex(state, segments.id);
  return idx < 0 ? notFound(state) : ok(state, issueRow(state.issues[idx]));
};

const normalizeAssignees = (raw: unknown): Array<{ login: string }> | undefined => {
  if (!Array.isArray(raw)) return undefined;
  const out: Array<{ login: string }> = [];
  for (const entry of raw) {
    if (typeof entry === 'string') out.push({ login: entry });
    else if (typeof entry === 'object' && entry !== null && typeof (entry as { login?: unknown }).login === 'string') {
      out.push({ login: (entry as { login: string }).login });
    }
  }
  return out;
};

const normalizeLabels = (raw: unknown): Array<{ name: string }> | undefined => {
  if (!Array.isArray(raw)) return undefined;
  const out: Array<{ name: string }> = [];
  for (const entry of raw) {
    if (typeof entry === 'string') out.push({ name: entry });
    else if (typeof entry === 'object' && entry !== null && typeof (entry as { name?: unknown }).name === 'string') {
      out.push({ name: (entry as { name: string }).name });
    }
  }
  return out;
};

const normalizeMilestone = (raw: unknown): RestIssueRow['milestone'] | undefined => {
  if (raw === null) return null;
  if (typeof raw === 'object' && raw !== null && typeof (raw as { title?: unknown }).title === 'string') {
    return raw as RestIssueRow['milestone'];
  }
  return undefined;
};

const patchIssue: RouteHandler = ({ state, input, segments }) => {
  const idx = findIssueIndex(state, segments.id);
  if (idx < 0) return notFound(state);
  const patch = input();
  const labels = normalizeLabels(patch.labels);
  const assignees = normalizeAssignees(patch.assignees);
  const milestone = normalizeMilestone(patch.milestone);
  const updated: ForgeState['issues'][number] = {
    ...state.issues[idx],
    ...(typeof patch.title === 'string' ? { title: patch.title } : {}),
    ...(typeof patch.body === 'string' || patch.body === null ? { body: patch.body } : {}),
    ...(typeof patch.state === 'string' ? { state: patch.state } : {}),
    ...(labels !== undefined ? { labels } : {}),
    ...(assignees !== undefined ? { assignees } : {}),
    ...(milestone !== undefined ? { milestone } : {}),
  };
  const issues = state.issues.map((i, n) => (n === idx ? updated : i));
  return ok({ ...state, issues }, issueRow(updated), { op: 'issue-edit', number: Number(segments.id), fields: Object.keys(patch) });
};

// Answers the adapter's owner-decision read (`issueComments`); posted comments are only logged, so a scenario seeds what a read returns.
const listIssueComments: RouteHandler = ({ state, params, segments }) =>
  hasIssueOrPr(state, segments.id) ? ok(state, page(state.comments?.[segments.id] ?? [], params)) : notFound(state);

const postIssueComment: RouteHandler = ({ state, input, segments }) => {
  if (!hasIssueOrPr(state, segments.id)) return notFound(state);
  const body = String(input().body ?? '');
  return ok(state, { id: 1, body }, { op: 'comment', number: Number(segments.id), body });
};

const updateTargetLabels = (
  state: ForgeState,
  id: string,
  transform: (current: string[]) => string[],
  write: ForgeWrite,
): HandleResult => {
  const issueIdx = findIssueIndex(state, id);
  if (issueIdx >= 0) {
    const labels = transform(labelNames(state.issues[issueIdx]));
    const issues = state.issues.map((i, n) => (n === issueIdx ? { ...i, labels } : i));
    return ok({ ...state, issues }, labels.map((n) => ({ name: n })), write);
  }
  const prIdx = findPrIndex(state, id);
  if (prIdx < 0) return notFound(state);
  const labels = transform(labelNames(state.prs[prIdx]));
  const prs = state.prs.map((p, n) => (n === prIdx ? { ...p, labels } : p));
  return ok({ ...state, prs }, labels.map((n) => ({ name: n })), write);
};

const addIssueLabels: RouteHandler = ({ state, input, segments }) => {
  const added = (input().labels as string[] | undefined) ?? [];
  return updateTargetLabels(
    state,
    segments.id,
    (current) => [...new Set([...current, ...added])],
    { op: 'label-add', number: Number(segments.id), labels: added },
  );
};

const removeIssueLabel: RouteHandler = ({ state, segments }) =>
  updateTargetLabels(
    state,
    segments.id,
    (current) => current.filter((l) => l !== segments.name),
    { op: 'label-remove', number: Number(segments.id), label: segments.name },
  );

const updateIssueAssignees = (mode: 'POST' | 'DELETE'): RouteHandler => ({ state, input, segments }) => {
  const idx = findIssueIndex(state, segments.id);
  if (idx < 0) return notFound(state);
  const users = (input().assignees as string[] | undefined) ?? [];
  const current = (state.issues[idx].assignees ?? []).map((a) => a.login);
  const logins = mode === 'POST' ? [...new Set([...current, ...users])] : current.filter((u) => !users.includes(u));
  const issues = state.issues.map((i, n) => (n === idx ? { ...i, assignees: logins.map((login) => ({ login })) } : i));
  return ok({ ...state, issues }, issueRow(issues[idx]), { op: mode === 'POST' ? 'assign' : 'unassign', number: Number(segments.id), assignees: users });
};

export const ISSUE_ROUTES: RouteDef[] = [
  { method: 'GET', pattern: ['issues'], run: listIssues },
  { method: 'GET', pattern: ['issues', ':id'], run: getIssue },
  { method: 'PATCH', pattern: ['issues', ':id'], run: patchIssue },
  { method: 'GET', pattern: ['issues', ':id', 'comments'], run: listIssueComments },
  { method: 'POST', pattern: ['issues', ':id', 'comments'], run: postIssueComment },
  { method: 'POST', pattern: ['issues', ':id', 'labels'], run: addIssueLabels },
  { method: 'DELETE', pattern: ['issues', ':id', 'labels', ':name'], run: removeIssueLabel },
  { method: 'POST', pattern: ['issues', ':id', 'assignees'], run: updateIssueAssignees('POST') },
  { method: 'DELETE', pattern: ['issues', ':id', 'assignees'], run: updateIssueAssignees('DELETE') },
];

// Only a branch's tip sha is modeled: a read by sha wants the commit's files and parents, so it stays unscripted.
const getCommitTip: RouteHandler = ({ state, argv, ctx, segments }) => {
  const sha = ctx.headSha?.(segments.id) ?? state.branches?.[segments.id];
  return sha === undefined ? unscripted(state, argv) : ok(state, { sha });
};

const listCheckRuns: RouteHandler = ({ state, params, segments }) => {
  const runs = state.checkRuns?.[segments.id] ?? [];
  return ok(state, { total_count: runs.length, check_runs: page(runs, params) });
};

const createCheckRun: RouteHandler = ({ state, input }) => {
  const body = input();
  const sha = String(body.head_sha ?? '');
  const existing = state.checkRuns?.[sha] ?? [];
  const run: RestCheckRun = {
    id: existing.length + 1,
    name: String(body.name ?? 'ci'),
    status: String(body.status ?? 'completed'),
    conclusion: body.conclusion === undefined ? null : (body.conclusion as string | null),
    started_at: FIXED_TIME,
  };
  const next = { ...state, checkRuns: { ...state.checkRuns, [sha]: [...existing, run] } };
  return ok(next, run, { op: 'check-run', sha, name: run.name, status: run.status, conclusion: run.conclusion });
};

const getCommitStatus: RouteHandler = ({ state, params, segments }) => {
  const statuses = state.statuses?.[segments.id] ?? [];
  const aggregate = statuses.some((s) => s.state === 'failure' || s.state === 'error')
    ? 'failure'
    : statuses.some((s) => s.state === 'pending')
      ? 'pending'
      : 'success';
  return ok(state, { state: aggregate, statuses: page(statuses, params) });
};

const listWorkflowRuns: RouteHandler = ({ state, argv, params }) => {
  if (!params.has('head_sha')) return unscripted(state, argv);
  return ok(state, { workflow_runs: state.workflowRuns?.[params.get('head_sha') ?? ''] ?? [] });
};

const listWorkflowJobs: RouteHandler = ({ state, params, segments }) => ok(state, { jobs: page(state.workflowJobs?.[segments.runId] ?? [], params) });

const getJobLogs: RouteHandler = ({ state, segments }) => {
  const log = state.jobLogs?.[segments.jobId];
  return log === undefined ? notFound(state) : { state, status: 0, stdout: log, stderr: '' };
};

export const CHECK_ACTION_ROUTES: RouteDef[] = [
  { method: 'GET', pattern: ['commits', ':id'], run: getCommitTip },
  { method: 'GET', pattern: ['commits', ':id', 'check-runs'], run: listCheckRuns },
  { method: 'POST', pattern: ['check-runs'], run: createCheckRun },
  { method: 'GET', pattern: ['commits', ':id', 'status'], run: getCommitStatus },
  { method: 'GET', pattern: ['actions', 'runs'], run: listWorkflowRuns },
  { method: 'GET', pattern: ['actions', 'runs', ':runId', 'jobs'], run: listWorkflowJobs },
  { method: 'GET', pattern: ['actions', 'jobs', ':jobId', 'logs'], run: getJobLogs },
];

export const REPO_ROUTES: RouteDef[] = [
  { method: 'GET', pattern: [], run: ({ state }) => ok(state, { full_name: state.repo, default_branch: 'main', allow_squash_merge: true, allow_merge_commit: true }) },
  { method: 'GET', pattern: ['stacks'], run: ({ state, params }) => ok(state, page(state.stacks ?? [], params)) },
  // The fake keeps no repo label registry: every create succeeds, so an "already exists" 422 is never scripted.
  { method: 'POST', pattern: ['labels'], run: ({ state, input }) => { const body = input(); return ok(state, body, { op: 'label-create', name: String(body.name ?? '') }); } },
];

export const CORE_ROUTES: RouteDef[] = [...REPO_ROUTES, ...ISSUE_ROUTES, ...CHECK_ACTION_ROUTES];

/** Dispatches a parsed `gh api` request against top-level endpoints and the repo-scoped route table. */
export const dispatchApiRoute = (
  state: ForgeState,
  argv: string[],
  req: ParsedApiArgv,
  stdin: string,
  ctx: ForgeContext,
  routes: RouteDef[],
): HandleResult => {
  const { method, path, params } = req;
  const [head, owner, repo, ...subpath] = path;
  if (method === 'GET' && path.length === 1 && head === 'user') return ok(state, { login: state.user?.login ?? 'e2e' });
  if (method === 'GET' && path.length === 1 && head === 'rate_limit') return ok(state, { resources: { core: RATE_LIMIT }, rate: RATE_LIMIT });
  const repoPath = state.repo.split('/');
  if (head !== 'repos' || owner !== repoPath[0] || repo !== repoPath[1]) return unscripted(state, argv);
  const input = (): Record<string, unknown> => req.fields ?? (req.input && stdin.trim() ? (JSON.parse(stdin) as Record<string, unknown>) : {});
  for (const route of routes) {
    if (route.method !== method) continue;
    const segments = matchPattern(route.pattern, subpath);
    if (segments !== null) return route.run({ state, argv, params, input, ctx, segments });
  }
  return unscripted(state, argv);
};
