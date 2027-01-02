import type { RestIssueRow, RestPrRow } from '../forge-adapter/github-rest.ts';
import {
  DELETE_BRANCH_FLAGS,
  ISSUE_LIST_FLAGS,
  ISSUE_VIEW_FLAGS,
  JQ_PATH,
  MERGE_METHODS,
  NO_VALUE_FLAGS,
  PR_CREATE_FLAGS,
  PR_EDIT_FLAGS,
  PR_LIST_FLAGS,
  PR_MERGE_FLAGS,
  PR_VIEW_FLAGS,
  flagValue,
  positionals,
} from './fake-forge-argv.ts';
import { ISSUE_FIELDS, PR_FIELDS, jsonFields, prStateWord, project } from './fake-forge-json.ts';
import { isOpenPr, labelNames, prRow, type ForgeContext, type ForgeState, type HandleResult } from './fake-forge-state.ts';

// Table-driven porcelain `gh` command translation onto the fake forge's REST handlers (or direct state answers).

/** A porcelain form either maps onto a REST argv, or is answered from the state alone, as gh would answer it. A mapped
 *  form's `render` turns the REST answer into gh's output, or null when gh's output holds a value the fake cannot
 *  derive (the call is then unscripted); `jq` is the `--jq` filter the host jq applies to the rendered JSON. */
export type Porcelain = { argv: string[]; stdin: string; render: (stdout: string) => string | null; jq?: string } | { answer: { status: number; stdout: string; stderr: string } };

type PorcelainInput = {
  state: ForgeState;
  rest: string[];
  ctx: ForgeContext;
  base: string;
  fields: string[] | undefined;
};

type PorcelainHandler = (input: PorcelainInput) => Porcelain | null;

const refuse = (stderr: string): Porcelain => ({ answer: { status: 1, stdout: '', stderr } });
const withSha = (sha: string | undefined): { sha?: string } => (sha ? { sha } : {});
const prUrl = (state: ForgeState, number: number): string => `https://github.com/${state.repo}/pull/${number}`;

const CHECK_BUCKET: Record<string, string> = {
  success: 'pass',
  failure: 'fail',
  error: 'fail',
  cancelled: 'cancel',
  timed_out: 'fail',
  action_required: 'fail',
  pending: 'pending',
  skipped: 'skipping',
  neutral: 'skipping',
};

/** `gh pr checks`: one `name<TAB>bucket<TAB>elapsed<TAB>url` line per check run and commit status on the head, exit 1 on a
 *  failure or a cancelled check, 8 while one is pending, and gh's "no checks reported" exit 1 when the head has none. */
const prChecks = (state: ForgeState, row: RestPrRow): Porcelain => {
  const runs = (state.checkRuns?.[row.head.sha] ?? []).map((r) => ({ name: r.name, bucket: CHECK_BUCKET[r.conclusion ?? 'pending'] ?? 'pending' }));
  const statuses = (state.statuses?.[row.head.sha] ?? []).map((st) => ({ name: st.context, bucket: CHECK_BUCKET[st.state] ?? 'pending' }));
  const checks = [...runs, ...statuses];
  if (checks.length === 0) return refuse(`no checks reported on the '${row.head.ref}' branch\n`);
  const status = checks.some((c) => c.bucket === 'fail' || c.bucket === 'cancel') ? 1 : checks.some((c) => c.bucket === 'pending') ? 8 : 0;
  return { answer: { status, stdout: checks.map((c) => `${c.name}\t${c.bucket}\t0\t\n`).join(''), stderr: '' } };
};

/** What `fake-forge-json.ts` reads to render one PR: its files and commits come from the origin, between the base's
 *  commit when it merged (or the base branch while open) and its head. A merged PR with no recorded base (seeded
 *  merged, or merged before the fake recorded it) has none, since its base branch may already contain its head. */
const prSource = (state: ForgeState, row: RestPrRow, ctx: ForgeContext) => {
  const merged = state.prs.find((p) => p.number === row.number)?.base_sha_at_merge;
  const baseRev = row.merged_at ? merged : (row.base?.ref ?? 'main');
  return {
    row,
    repo: state.repo,
    checkRuns: state.checkRuns?.[row.head.sha] ?? [],
    statuses: state.statuses?.[row.head.sha] ?? [],
    files: () => (baseRev === undefined ? undefined : ctx.files?.(baseRev, row.head.sha)),
    commits: () => (baseRev === undefined ? undefined : ctx.commits?.(baseRev, row.head.sha)),
  };
};

/** gh's `--json` output: one object for a view, an array for a list; null when a row holds an unmodeled value. */
const jsonOut = (rows: Array<Record<string, unknown> | null>, single: boolean): string | null =>
  rows.some((r) => r === null) ? null : `${JSON.stringify(single ? rows[0] : rows)}\n`;

const numericSelector = (args: string[], spec: Map<string, string>): string | null => {
  const selector = positionals(args, spec);
  return selector?.length === 1 && /^\d+$/.test(selector[0]) ? selector[0] : null;
};

const handleIssueView: PorcelainHandler = ({ state, rest, base, fields }) => {
  const id = numericSelector(rest, ISSUE_VIEW_FLAGS);
  if (id === null) return null;
  const text = (stdout: string): string => {
    const row = JSON.parse(stdout) as { title: string; body: string };
    return `${row.title}\n\n${row.body}\n`;
  };
  const gh = (stdout: string): string | null => jsonOut([project(fields ?? [], ISSUE_FIELDS, { row: JSON.parse(stdout) as RestIssueRow, repo: state.repo })], true);
  return { argv: ['api', '-X', 'GET', `${base}/issues/${id}`], stdin: '', render: fields ? gh : text };
};

const handleIssueList: PorcelainHandler = ({ state, rest, base, fields }) => {
  if (positionals(rest, ISSUE_LIST_FLAGS)?.length !== 0) return null;
  const query = new URLSearchParams({ state: flagValue(rest, '--state', '-s') ?? 'open', per_page: flagValue(rest, '--limit', '-L') ?? '30' });
  const label = flagValue(rest, '--label', '-l');
  if (label) query.set('labels', label);
  const text = (stdout: string): string =>
    (JSON.parse(stdout) as RestIssueRow[])
      .map((row) => `${row.number}\t${row.state.toUpperCase()}\t${row.title}\t${labelNames(row).join(', ')}\t${row.updated_at}\n`)
      .join('');
  const gh = (stdout: string): string | null =>
    jsonOut((JSON.parse(stdout) as RestIssueRow[]).map((row) => project(fields ?? [], ISSUE_FIELDS, { row, repo: state.repo })), false);
  return { argv: ['api', '-X', 'GET', `${base}/issues?${query}`], stdin: '', render: fields ? gh : text };
};

// Without --json, gh prints `pr view` and `pr list` as the tab-separated text it writes when stdout is not a terminal.
const handlePrView: PorcelainHandler = ({ state, rest, ctx, base, fields }) => {
  const id = numericSelector(rest, PR_VIEW_FLAGS);
  if (id === null) return null;
  const url = prUrl(state, Number(id));
  const gh = (stdout: string): string | null => jsonOut([project(fields ?? [], PR_FIELDS, prSource(state, JSON.parse(stdout) as RestPrRow, ctx))], true);
  const text = (stdout: string): string => {
    const row = JSON.parse(stdout) as RestPrRow;
    return `title:\t${row.title}\nstate:\t${prStateWord(row)}\nlabels:\t${labelNames(row).join(', ')}\nnumber:\t${row.number}\nurl:\t${url}\n--\n${row.body ?? ''}\n`;
  };
  return { argv: ['api', '-X', 'GET', `${base}/pulls/${id}`], stdin: '', render: fields ? gh : text };
};

const handlePrList: PorcelainHandler = ({ state, rest, ctx, base, fields }) => {
  if (positionals(rest, PR_LIST_FLAGS)?.length !== 0) return null;
  // gh's `--state merged` has no REST twin: it is the closed PRs that merged, so every row is read and `--limit` applies
  // after that filter.
  const wanted = flagValue(rest, '--state', '-s') ?? 'open';
  const limit = Number(flagValue(rest, '--limit', '-L') ?? 30);
  if (!Number.isInteger(limit) || limit < 1) return null;
  const query = new URLSearchParams({ state: wanted === 'merged' ? 'closed' : wanted, per_page: String(Math.max(1, state.prs.length)) });
  const head = flagValue(rest, '--head', '-H');
  if (head !== undefined) query.set('head', `${state.repo.split('/')[0]}:${head}`);
  const rows = (stdout: string): RestPrRow[] => (JSON.parse(stdout) as RestPrRow[]).filter((row) => wanted !== 'merged' || row.merged_at).slice(0, limit);
  const text = (stdout: string): string => rows(stdout).map((row) => `${row.number}\t${row.title}\t${row.head.ref}\t${prStateWord(row)}\t${row.created_at}\n`).join('');
  // `gh pr list` reads GraphQL, which reports the mergeability the REST list row leaves out (`PR_ROW_KEYS`).
  const seeded = (row: RestPrRow): RestPrRow => ({ ...row, mergeable: state.prs.find((p) => p.number === row.number)?.mergeable ?? null });
  const gh = (stdout: string): string | null => jsonOut(rows(stdout).map(seeded).map((row) => project(fields ?? [], PR_FIELDS, prSource(state, row, ctx))), false);
  return { argv: ['api', '-X', 'GET', `${base}/pulls?${query}`], stdin: '', render: fields ? gh : text };
};

// `--delete-branch` is accepted and not acted on: branches live in the run's git origin, which the fake does not own.
const handlePrMerge: PorcelainHandler = ({ state, rest, base }) => {
  const methods = rest.filter((a) => MERGE_METHODS.has(a));
  const id = numericSelector(rest.filter((a) => !MERGE_METHODS.has(a) && !DELETE_BRANCH_FLAGS.has(a)), PR_MERGE_FLAGS);
  if (id === null || methods.length > 1) return null;
  if (methods.length === 0) return refuse('--merge, --rebase, or --squash required when not running interactively\n');
  const pr = state.prs.find((p) => p.number === Number(id));
  if (pr?.merged_at) return refuse(`Pull request ${state.repo}#${id} was already merged\n`);
  const body = JSON.stringify({ merge_method: MERGE_METHODS.get(methods[0]), ...withSha(flagValue(rest, '--match-head-commit', '--match-head-commit')) });
  return { argv: ['api', '-X', 'PUT', `${base}/pulls/${id}/merge`, '--input', '-'], stdin: body, render: () => `✓ Merged pull request ${state.repo}#${id}\n` };
};

const handlePrEdit: PorcelainHandler = ({ state, rest, base }) => {
  const id = numericSelector(rest, PR_EDIT_FLAGS);
  if (id === null) return null;
  const patch = Object.fromEntries(
    ([['title', '--title', '-t'], ['body', '--body', '-b'], ['base', '--base', '-B']] as const).flatMap(([key, long, short]) => {
      const value = flagValue(rest, long, short);
      return value === undefined ? [] : [[key, value]];
    }),
  );
  return { argv: ['api', '-X', 'PATCH', `${base}/pulls/${id}`, '--input', '-'], stdin: JSON.stringify(patch), render: () => `${prUrl(state, Number(id))}\n` };
};

const findTargetPr = (state: ForgeState, rest: string[]): { row: ReturnType<typeof prRow> } | Porcelain | null => {
  const id = numericSelector(rest, NO_VALUE_FLAGS);
  if (id === null) return null;
  const pr = state.prs.find((p) => p.number === Number(id));
  return pr ? { row: prRow(pr, state.repo) } : refuse(`could not find pull request #${id}\n`);
};

const handlePrChecks: PorcelainHandler = ({ state, rest }) => {
  const found = findTargetPr(state, rest);
  return found && 'row' in found ? prChecks(state, found.row) : found;
};

const handlePrDiff: PorcelainHandler = ({ state, rest, ctx }) => {
  const found = findTargetPr(state, rest);
  if (!found || !('row' in found)) return found;
  const diff = ctx.diff?.(found.row.base.ref, found.row.head.ref);
  return diff === undefined ? null : { answer: { status: 0, stdout: diff, stderr: '' } };
};

const handlePrCreate: PorcelainHandler = ({ state, rest, ctx, base }) => {
  if (positionals(rest, PR_CREATE_FLAGS)?.length !== 0) return null;
  const body = JSON.stringify({
    title: flagValue(rest, '--title', '-t') ?? '',
    body: flagValue(rest, '--body', '-b') ?? '',
    head: flagValue(rest, '--head', '-H') ?? ctx.branch ?? 'HEAD',
    base: flagValue(rest, '--base', '-B') ?? 'main',
  });
  const url = (stdout: string): string => `${prUrl(state, (JSON.parse(stdout) as { number: number }).number)}\n`;
  return { argv: ['api', '-X', 'POST', `${base}/pulls`, '--input', '-'], stdin: body, render: url };
};

export const PORCELAIN_HANDLERS: Record<string, PorcelainHandler> = {
  'issue view': handleIssueView,
  'issue list': handleIssueList,
  'pr view': handlePrView,
  'pr list': handlePrList,
  'pr merge': handlePrMerge,
  'pr edit': handlePrEdit,
  'pr checks': handlePrChecks,
  'pr diff': handlePrDiff,
  'pr create': handlePrCreate,
};

/** Maps the porcelain `gh issue|pr` commands onto the `gh api` argv the REST handlers already answer, so both entry
 *  points share one state transition. Anything else is null (unscripted). */
export const porcelainForm = (state: ForgeState, argv: string[], ctx: ForgeContext): Porcelain | null => {
  const [group, verb, ...rest] = argv;
  const handler = PORCELAIN_HANDLERS[`${group} ${verb}`];
  if (!handler) return null;
  const jsonSpec = flagValue(rest, '--json', '--json');
  const fields = jsonSpec === undefined ? undefined : jsonFields(jsonSpec, group === 'pr' ? PR_FIELDS : ISSUE_FIELDS);
  if (fields === null) return null;
  return handler({ state, rest, ctx, base: `repos/${state.repo}`, fields });
};

/** A mapped form with `--jq`/`-q` runs the filter over its `--json` projection, as gh does. With the host jq any filter
 *  on a view or a list runs; without it, only a `.a.b` path on a view, so the rest stays unscripted. */
export const porcelain = (state: ForgeState, argv: string[], ctx: ForgeContext): Porcelain | null => {
  const mapped = porcelainForm(state, argv, ctx);
  const filter = flagValue(argv, '--jq', '-q');
  if (!mapped || filter === undefined) return mapped;
  if (!('render' in mapped) || !argv.includes('--json')) return null;
  if (ctx.jq) return { ...mapped, jq: filter };
  return argv[1] === 'view' && JQ_PATH.test(filter) ? { ...mapped, jq: filter } : null;
};

/** Removes the single positional selector from a validated porcelain argv, leaving value-taking flags and their values intact. */
const withoutFirstPositional = (args: string[], spec: Map<string, string>): string[] => {
  const out: string[] = [];
  let stripped = false;
  for (let i = 0; i < args.length; i++) {
    if (!stripped && !args[i].startsWith('-')) {
      stripped = true;
      continue;
    }
    out.push(args[i]);
    if (spec.has(args[i]) && i + 1 < args.length) out.push(args[++i]);
  }
  return out;
};

/** `gh pr view|checks|diff` with no number targets the PR whose head is the current branch, and one given a branch name
 *  targets that branch's PR: the open one, else the newest closed or merged one, as gh resolves it. Either exits 1 when
 *  the branch has none. */
export const resolveBranchPr = (state: ForgeState, args: string[], ctx: ForgeContext): string[] | HandleResult => {
  const [group, verb, ...rest] = args;
  const spec = verb === 'view' ? PR_VIEW_FLAGS : verb === 'checks' || verb === 'diff' ? NO_VALUE_FLAGS : undefined;
  if (group !== 'pr' || !spec) return args;
  const selector = positionals(rest, spec);
  // A URL or `#n` selector is not a branch; the fake does not resolve those, so they stay unscripted.
  const named = selector?.length === 1 && !/^\d+$/.test(selector[0]) && !/^#|:\/\//.test(selector[0]) ? selector[0] : undefined;
  if (selector?.length === 0 && ctx.branch === undefined) {
    return { state, status: 1, stdout: '', stderr: 'could not determine current branch: failed to run git: not on any branch\n' };
  }
  const branch = selector?.length === 0 ? ctx.branch : named;
  if (branch === undefined) return args;
  const onBranch = state.prs.map((p) => prRow(p, state.repo)).filter((row) => row.head.ref === branch);
  const pr = onBranch.find(isOpenPr) ?? onBranch.sort((a, b) => b.number - a.number)[0];
  if (!pr) return { state, status: 1, stdout: '', stderr: `no pull requests found for branch "${branch}"\n` };
  const remaining = named === undefined ? rest : withoutFirstPositional(rest, spec);
  return [group, verb, String(pr.number), ...remaining];
};
