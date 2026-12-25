import { createHash } from 'node:crypto';
import { closedIssues } from '../campaign-status/merged.ts';
import type { RestCheckRun, RestIssueRow, RestPrRow, RestStatus } from '../forge-adapter/github-rest.ts';
import { ISSUE_FIELDS, PR_FIELDS, jsonFields, prStateWord, project, type GhCommit, type GhFile } from './fake-forge-json.ts';

// A stateful fake of the GitHub REST surface the adapter calls through `gh api` (ADR-053 D1). It is
// the in-process sibling of `campaign-status/forge-fake.ts`: that one scripts reads for the status
// page, this one also remembers writes so a scenario can run several scripts against one forge.
// `handle` is pure over the state; `scripts/e2e-forge.ts` does the file I/O around it.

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

/** Exit status of an argv the fake does not script: the caller must not guess an answer. */
export const UNSCRIPTED_STATUS = 97;

const FIXED_TIME = '2026-01-01T00:00:00Z';

// `gh api rate_limit`'s core budget: never spent, and a reset far enough ahead that no pacing check waits on it.
const RATE_LIMIT = { limit: 5000, used: 0, remaining: 5000, reset: 4102444800 };

const paddedBody = (body: string | null | undefined, pad?: number): string => {
  const base = body ?? '';
  return typeof pad === 'number' && pad > 0 ? `${base}${base ? '\n' : ''}${'x'.repeat(pad)}` : base;
};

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

/** A deterministic 40-hex head sha, so a rerun opens the same PR. */
const shaOf = (seed: string): string => createHash('sha1').update(seed).digest('hex');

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

type Parsed = { method: string; path: string[]; params: URLSearchParams; input: boolean; fields?: Record<string, unknown> };

/** gh's `-F` value: `true`, `false`, `null` and integers are typed, anything else is a string. A `@file` value is not
 *  read, so it makes the argv unscripted. */
const typedField = (value: string): unknown | null => {
  if (value.startsWith('@')) return null;
  if (value === 'true' || value === 'false') return value === 'true';
  if (value === 'null') return 'null';
  return /^-?\d+$/.test(value) ? Number(value) : value;
};

/** `gh api [-X METHOD] [--allow-escape-sequences] <endpoint> [--input - | -f/-F key=value...]`; anything else is null.
 *  As in gh, a field or `--input` with no `-X` makes the method POST, and a GET's fields are sent as query parameters.
 *  A `key[]` or `key[sub]` field, which gh nests into an array or object, is not built, so it is null. */
const parseArgv = (argv: string[]): Parsed | null => {
  if (argv[0] !== 'api') return null;
  let method: string | null = null;
  let endpoint: string | null = null;
  let input = false;
  let fields: Record<string, unknown> | undefined;
  for (let i = 1; i < argv.length; i++) {
    if (argv[i] === '-X') method = argv[++i] ?? '';
    else if (argv[i] === '--allow-escape-sequences') continue;
    else if (argv[i] === '--input') {
      if (argv[++i] !== '-') return null;
      input = true;
    } else if (['-f', '--raw-field', '-F', '--field'].includes(argv[i])) {
      const typed = argv[i] === '-F' || argv[i] === '--field';
      const pair = argv[++i] ?? '';
      const at = pair.indexOf('=');
      if (at <= 0 || /[[\]]/.test(pair.slice(0, at))) return null;
      const value = typed ? typedField(pair.slice(at + 1)) : pair.slice(at + 1);
      if (value === null) return null;
      fields = { ...fields, [pair.slice(0, at)]: value === 'null' && typed ? null : value };
    } else if (endpoint === null) endpoint = argv[i];
    else return null;
  }
  if (endpoint === null || (input && fields)) return null;
  const url = new URL(endpoint, 'http://forge.invalid/');
  const verb = method ?? (fields || input ? 'POST' : 'GET');
  if (verb === 'GET' && fields) {
    for (const [key, value] of Object.entries(fields)) url.searchParams.append(key, String(value));
    fields = undefined;
  }
  return { method: verb, path: url.pathname.split('/').filter(Boolean).map(decodeURIComponent), params: url.searchParams, input, fields };
};

const ok = (state: ForgeState, body: unknown, write?: ForgeWrite): HandleResult => ({ state, status: 0, stdout: `${JSON.stringify(body)}\n`, stderr: '', write });
const notFound = (state: ForgeState): HandleResult => ({ state, status: 1, stdout: '', stderr: 'gh: Not Found (HTTP 404)\n' });
const READ_VERBS = new Set(['view', 'list', 'checks', 'diff', 'status']);
/** The `gh api` flags a read may carry, by whether they take a value. A field flag is a read's query parameter only
 *  under an explicit `-X GET|HEAD`. */
const API_READ_VALUED = new Set(['--jq', '-q', '-H', '--header', '--cache', '--hostname', '-t', '--template']);
const API_READ_SWITCHES = new Set(['--paginate', '--slurp', '-i', '--include', '--silent', '--verbose']);
const API_FIELD_FLAGS = new Set(['-f', '--raw-field', '-F', '--field']);

const apiCallKind = (args: string[]): 'read' | 'write' => {
  let endpoint = false;
  let fields = false;
  let explicitGet = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '-X' || a === '--method') {
      if (!/^(GET|HEAD)$/i.test(args[++i] ?? '')) return 'write';
      explicitGet = true;
    } else if (API_FIELD_FLAGS.has(a)) {
      fields = true;
      i++;
    } else if (API_READ_VALUED.has(a)) i++;
    else if (API_READ_SWITCHES.has(a)) continue;
    else if (a.startsWith('-') || endpoint) return 'write';
    else endpoint = true;
  }
  return fields && !explicitGet ? 'write' : 'read';
};

/** Whether a `gh` argv only reads the forge, failing closed: anything not provably a read is a write. Reads are a
 *  `--help` that is not a flag's value, `auth status`, `search`, a `<group> view|list|checks|diff|status`, and a
 *  `gh api` call `apiCallKind` passes: any flag outside its sets, a `--flag=value` or an attached `-Xvalue` included,
 *  makes it a write. */
export const forgeCallKind = (argv: string[]): 'read' | 'write' => {
  const help = argv.findIndex((a, i) => a === '--help' && !(argv[i - 1] ?? '').startsWith('-'));
  if (help >= 0 || argv[0] === 'search' || (argv[0] === 'auth' && argv[1] === 'status')) return 'read';
  if (argv[0] === 'api') return apiCallKind(argv.slice(1));
  return argv.length > 1 && READ_VERBS.has(argv[1]) ? 'read' : 'write';
};

const unscripted = (state: ForgeState, argv: string[]): HandleResult => ({
  state,
  status: UNSCRIPTED_STATUS,
  stdout: '',
  stderr: `e2e fake forge: unscripted argv: ${argv.join(' ')}\n`,
  write: { op: 'unscripted', kind: forgeCallKind(argv), argv },
});

const page = <T>(rows: T[], params: URLSearchParams): T[] => {
  const perPage = Number(params.get('per_page') ?? 30);
  const index = Number(params.get('page') ?? 1);
  return rows.slice((index - 1) * perPage, index * perPage);
};

const wantedState = (params: URLSearchParams, rowState: string): boolean => {
  const wanted = params.get('state') ?? 'open';
  return wanted === 'all' || wanted === rowState;
};

const nextNumber = (state: ForgeState): number => Math.max(0, ...state.issues.map((i) => i.number), ...state.prs.map((p) => p.number)) + 1;

const labelNames = (row: { labels?: Array<{ name: string } | string> }): string[] => (row.labels ?? []).map((l) => (typeof l === 'string' ? l : l.name));

const REVIEW_STATE_BY_EVENT: Record<string, string> = {
  APPROVE: 'APPROVED',
  REQUEST_CHANGES: 'CHANGES_REQUESTED',
  COMMENT: 'COMMENTED',
};

const markPrMerged = (state: ForgeState, prIndex: number, baseSha?: string): ForgeState => {
  const target = prRow(state.prs[prIndex], state.repo);
  const closed = (target.base?.ref ?? 'main') === 'main' ? closedIssues(target.body ?? '') : [];
  return {
    ...state,
    issues: state.issues.map((i) => (closed.includes(i.number) ? { ...i, state: 'closed' } : i)),
    prs: state.prs.map((p, n) => (n === prIndex ? { ...p, state: 'closed', merged_at: FIXED_TIME, ...(baseSha ? { base_sha_at_merge: baseSha } : {}) } : p)),
  };
};

/** A porcelain form either maps onto a REST argv, or is answered from the state alone, as gh would answer it. A mapped
 *  form's `render` turns the REST answer into gh's output, or null when gh's output holds a value the fake cannot
 *  derive (the call is then unscripted); `jq` is the `--jq` filter the host jq applies to the rendered JSON. */
type Porcelain = { argv: string[]; stdin: string; render: (stdout: string) => string | null; jq?: string } | { answer: { status: number; stdout: string; stderr: string } };
const refuse = (stderr: string): Porcelain => ({ answer: { status: 1, stdout: '', stderr } });

const flagValue = (argv: string[], long: string, short: string): string | undefined => {
  const at = argv.findIndex((a) => a === long || a === short);
  return at < 0 ? undefined : argv[at + 1];
};

const REPO_FLAGS = new Set(['-R', '--repo']);
/** The value flags a porcelain form maps, keyed by every spelling to the flag's long name. */
const flagSpec = (groups: string[][]): Map<string, string> => new Map(groups.flatMap((g) => g.map((f): [string, string] => [f, g[0]])));
const PR_CREATE_FLAGS = flagSpec([['--title', '-t'], ['--body', '-b'], ['--head', '-H'], ['--base', '-B']]);
const ISSUE_LIST_FLAGS = flagSpec([['--state', '-s'], ['--limit', '-L'], ['--label', '-l'], ['--json'], ['--jq', '-q']]);
const ISSUE_VIEW_FLAGS = flagSpec([['--json'], ['--jq', '-q']]);
const PR_VIEW_FLAGS = flagSpec([['--json'], ['--jq', '-q']]);
const PR_LIST_FLAGS = flagSpec([['--state', '-s'], ['--limit', '-L'], ['--json'], ['--head', '-H'], ['--jq', '-q']]);
const PR_MERGE_FLAGS = flagSpec([['--match-head-commit']]);
const NO_VALUE_FLAGS = flagSpec([]);
const PR_EDIT_FLAGS = flagSpec([['--title', '-t'], ['--body', '-b'], ['--base', '-B']]);
const MERGE_METHODS = new Map([['--merge', 'merge'], ['--squash', 'squash'], ['--rebase', 'rebase']]);
const DELETE_BRANCH_FLAGS = new Set(['--delete-branch', '-d']);

/** Each mapped porcelain command's selector, value flags and switches, which its `--help` lists. A `--help` right after
 *  one of its value flags is that flag's value, as cobra reads it, not a help request. */
const PORCELAIN_FORMS: Record<string, { selector: string; valued: Map<string, string>; switches: string[] }> = {
  'issue view': { selector: '<number>', valued: ISSUE_VIEW_FLAGS, switches: [] },
  'issue list': { selector: '', valued: ISSUE_LIST_FLAGS, switches: [] },
  'pr view': { selector: '[<number> | <branch>]', valued: PR_VIEW_FLAGS, switches: [] },
  'pr list': { selector: '', valued: PR_LIST_FLAGS, switches: [] },
  'pr merge': { selector: '<number>', valued: PR_MERGE_FLAGS, switches: [...MERGE_METHODS.keys(), ...DELETE_BRANCH_FLAGS] },
  'pr edit': { selector: '<number>', valued: PR_EDIT_FLAGS, switches: [] },
  'pr create': { selector: '', valued: PR_CREATE_FLAGS, switches: [] },
  'pr checks': { selector: '[<number> | <branch>]', valued: NO_VALUE_FLAGS, switches: [] },
  'pr diff': { selector: '[<number> | <branch>]', valued: NO_VALUE_FLAGS, switches: [] },
};

/** gh's usage for a mapped form asked for `--help`; undefined for any other argv. */
const helpText = (argv: string[]): string | undefined => {
  const form = PORCELAIN_FORMS[`${argv[0]} ${argv[1]}`];
  const at = argv.indexOf('--help');
  if (!form || at < 2 || form.valued.has(argv[at - 1])) return undefined;
  const flags = [...form.valued.keys(), ...form.switches].map((f) => `  ${f}\n`).join('');
  return `Usage:  gh ${argv[0]} ${argv[1]}${form.selector ? ` ${form.selector}` : ''} [flags]\n\nFLAGS\n${flags}`;
};

const JQ_PATH = /^(\.[A-Za-z_][A-Za-z0-9_]*)+$/;
const JQ_FLAGS = new Set(['--jq', '-q']);

/** gh's `--jq` for a plain `.a.b` path, a string printing raw, null as an empty line and anything else as JSON: the
 *  fallback when the host has no jq. Undefined for any other filter, and the path yields null where it would index an
 *  array or a scalar (a jq error whose text the fallback does not reproduce), so either call stays unscripted. */
const jqPath = (filter: string): ((stdout: string) => string | null) | undefined => {
  if (!JQ_PATH.test(filter)) return undefined;
  const keys = filter.slice(1).split('.');
  return (stdout: string): string | null => {
    let value: unknown = JSON.parse(stdout);
    for (const key of keys) {
      if (value === null || value === undefined) break;
      if (typeof value !== 'object' || Array.isArray(value)) return null;
      value = Object.hasOwn(value, key) ? (value as Record<string, unknown>)[key] : null;
    }
    return `${typeof value === 'string' ? value : value === null || value === undefined ? '' : JSON.stringify(value)}\n`;
  };
};

/** Runs `filter` over `stdout` with the host jq, or the `.a.b` fallback without one; gh exits 1 with jq's message when the
 *  filter fails, after any write the call made. Null when the fallback cannot answer, so the caller goes unscripted. */
const applyJq = (res: HandleResult, stdout: string, filter: string, ctx: ForgeContext): HandleResult | null => {
  if (!ctx.jq) {
    const path = jqPath(filter);
    if (!path) throw new Error(`applyJq: no host jq for the non-path filter ${filter}; callers send such a call unscripted first`);
    const out = path(stdout);
    return out === null ? null : { ...res, stdout: out };
  }
  const out = ctx.jq(filter, stdout);
  return out.ok ? { ...res, stdout: out.out } : { ...res, status: 1, stdout: '', stderr: out.err };
};

const withSha = (sha: string | undefined): { sha?: string } => (sha ? { sha } : {});

/** The positional args of a porcelain argv whose flags are all mapped, each at most once and followed by its value; null
 *  when one is not, since `flagValue` reads one value per flag and the handler would otherwise drop a flag or a repeat
 *  silently. */
const positionals = (args: string[], spec: Map<string, string>): string[] | null => {
  const seen = new Set<string>();
  const found: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (!args[i].startsWith('-')) {
      found.push(args[i]);
      continue;
    }
    const name = spec.get(args[i]);
    if (!name || seen.has(name) || i + 1 >= args.length) return null;
    seen.add(name);
    i++;
  }
  return found;
};

const prUrl = (state: ForgeState, number: number): string => `https://github.com/${state.repo}/pull/${number}`;

const CHECK_BUCKET: Record<string, string> = { success: 'pass', failure: 'fail', error: 'fail', cancelled: 'cancel', timed_out: 'fail', action_required: 'fail', pending: 'pending', skipped: 'skipping', neutral: 'skipping' };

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

/** Maps the porcelain `gh issue view|issue list|pr create|pr view|pr list` onto the `gh api` argv the REST handlers
 *  already answer, so both entry points share one state transition. Anything else is null (unscripted). */
const porcelainForm = (state: ForgeState, argv: string[], ctx: ForgeContext): Porcelain | null => {
  const [group, verb, ...rest] = argv;
  if (group !== 'issue' && group !== 'pr') return null;
  const jsonSpec = flagValue(rest, '--json', '--json');
  const fields = jsonSpec === undefined ? undefined : jsonFields(jsonSpec, group === 'pr' ? PR_FIELDS : ISSUE_FIELDS);
  if (fields === null) return null;
  const base = `repos/${state.repo}`;
  const issueJson = (rows: RestIssueRow[]) => rows.map((row) => project(fields ?? [], ISSUE_FIELDS, { row, repo: state.repo }));
  const prJson = (rows: RestPrRow[]) => rows.map((row) => project(fields ?? [], PR_FIELDS, prSource(state, row, ctx)));
  if (group === 'issue' && verb === 'view') {
    const selector = positionals(rest, ISSUE_VIEW_FLAGS);
    if (selector?.length !== 1 || !/^\d+$/.test(selector[0])) return null;
    const text = (stdout: string): string => {
      const row = JSON.parse(stdout) as { title: string; body: string };
      return `${row.title}\n\n${row.body}\n`;
    };
    const gh = (stdout: string): string | null => jsonOut(issueJson([JSON.parse(stdout) as RestIssueRow]), true);
    return { argv: ['api', '-X', 'GET', `${base}/issues/${selector[0]}`], stdin: '', render: fields ? gh : text };
  }
  if (group === 'issue' && verb === 'list') {
    if (positionals(rest, ISSUE_LIST_FLAGS)?.length !== 0) return null;
    const query = new URLSearchParams({ state: flagValue(rest, '--state', '-s') ?? 'open', per_page: flagValue(rest, '--limit', '-L') ?? '30' });
    const label = flagValue(rest, '--label', '-l');
    if (label) query.set('labels', label);
    const text = (stdout: string): string =>
      (JSON.parse(stdout) as RestIssueRow[])
        .map((row) => `${row.number}\t${row.state.toUpperCase()}\t${row.title}\t${labelNames(row).join(', ')}\t${row.updated_at}\n`)
        .join('');
    const gh = (stdout: string): string | null => jsonOut(issueJson(JSON.parse(stdout) as RestIssueRow[]), false);
    return { argv: ['api', '-X', 'GET', `${base}/issues?${query}`], stdin: '', render: fields ? gh : text };
  }
  // Without --json, gh prints `pr view` and `pr list` as the tab-separated text it writes when stdout is not a terminal.
  if (group === 'pr' && verb === 'view') {
    const selector = positionals(rest, PR_VIEW_FLAGS);
    if (selector?.length !== 1 || !/^\d+$/.test(selector[0])) return null;
    const url = prUrl(state, Number(selector[0]));
    const gh = (stdout: string): string | null => jsonOut(prJson([JSON.parse(stdout) as RestPrRow]), true);
    const text = (stdout: string): string => {
      const row = JSON.parse(stdout) as RestPrRow;
      return `title:\t${row.title}\nstate:\t${prStateWord(row)}\nlabels:\t${labelNames(row).join(', ')}\nnumber:\t${row.number}\nurl:\t${url}\n--\n${row.body ?? ''}\n`;
    };
    return { argv: ['api', '-X', 'GET', `${base}/pulls/${selector[0]}`], stdin: '', render: fields ? gh : text };
  }
  if (group === 'pr' && verb === 'list') {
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
    const gh = (stdout: string): string | null => jsonOut(prJson(rows(stdout).map(seeded)), false);
    return { argv: ['api', '-X', 'GET', `${base}/pulls?${query}`], stdin: '', render: fields ? gh : text };
  }
  // `--delete-branch` is accepted and not acted on: branches live in the run's git origin, which the fake does not own.
  if (group === 'pr' && verb === 'merge') {
    const methods = rest.filter((a) => MERGE_METHODS.has(a));
    const selector = positionals(rest.filter((a) => !MERGE_METHODS.has(a) && !DELETE_BRANCH_FLAGS.has(a)), PR_MERGE_FLAGS);
    if (selector?.length !== 1 || !/^\d+$/.test(selector[0]) || methods.length > 1) return null;
    if (methods.length === 0) return refuse('--merge, --rebase, or --squash required when not running interactively\n');
    const pr = state.prs.find((p) => p.number === Number(selector[0]));
    if (pr?.merged_at) return refuse(`Pull request ${state.repo}#${selector[0]} was already merged\n`);
    const done = (): string => `✓ Merged pull request ${state.repo}#${selector[0]}\n`;
    return { argv: ['api', '-X', 'PUT', `${base}/pulls/${selector[0]}/merge`, '--input', '-'], stdin: JSON.stringify({ merge_method: MERGE_METHODS.get(methods[0]), ...withSha(flagValue(rest, '--match-head-commit', '--match-head-commit')) }), render: done };
  }
  if (group === 'pr' && verb === 'edit') {
    const selector = positionals(rest, PR_EDIT_FLAGS);
    if (selector?.length !== 1 || !/^\d+$/.test(selector[0])) return null;
    const patch = Object.fromEntries(
      ([['title', '--title', '-t'], ['body', '--body', '-b'], ['base', '--base', '-B']] as const).flatMap(([key, long, short]) => {
        const value = flagValue(rest, long, short);
        return value === undefined ? [] : [[key, value]];
      }),
    );
    return { argv: ['api', '-X', 'PATCH', `${base}/pulls/${selector[0]}`, '--input', '-'], stdin: JSON.stringify(patch), render: () => `${prUrl(state, Number(selector[0]))}\n` };
  }
  if (group === 'pr' && (verb === 'checks' || verb === 'diff')) {
    const selector = positionals(rest, NO_VALUE_FLAGS);
    if (selector?.length !== 1 || !/^\d+$/.test(selector[0])) return null;
    const pr = state.prs.find((p) => p.number === Number(selector[0]));
    if (!pr) return refuse(`could not find pull request #${selector[0]}\n`);
    const row = prRow(pr, state.repo);
    if (verb === 'diff') {
      const diff = ctx.diff?.(row.base.ref, row.head.ref);
      return diff === undefined ? null : { answer: { status: 0, stdout: diff, stderr: '' } };
    }
    return prChecks(state, row);
  }
  if (group === 'pr' && verb === 'create') {
    if (positionals(rest, PR_CREATE_FLAGS)?.length !== 0) return null;
    const body = JSON.stringify({
      title: flagValue(rest, '--title', '-t') ?? '',
      body: flagValue(rest, '--body', '-b') ?? '',
      head: flagValue(rest, '--head', '-H') ?? 'HEAD',
      base: flagValue(rest, '--base', '-B') ?? 'main',
    });
    const url = (stdout: string): string => `${prUrl(state, (JSON.parse(stdout) as { number: number }).number)}\n`;
    return { argv: ['api', '-X', 'POST', `${base}/pulls`, '--input', '-'], stdin: body, render: url };
  }
  return null;
};

/** A mapped form with `--jq`/`-q` runs the filter over its `--json` projection, as gh does. With the host jq any filter
 *  on a view or a list runs; without it, only a `.a.b` path on a view, so the rest stays unscripted. */
const porcelain = (state: ForgeState, argv: string[], ctx: ForgeContext): Porcelain | null => {
  const mapped = porcelainForm(state, argv, ctx);
  const filter = flagValue(argv, '--jq', '-q');
  if (!mapped || filter === undefined) return mapped;
  if (!('render' in mapped) || !argv.includes('--json')) return null;
  if (ctx.jq) return { ...mapped, jq: filter };
  return argv[1] === 'view' && JQ_PATH.test(filter) ? { ...mapped, jq: filter } : null;
};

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

/** A pull request the forge still follows: neither closed nor merged. */
export const isOpenPr = (p: ForgeState['prs'][number]): boolean => (p.state ?? 'open') === 'open' && !p.merged_at;

/** Open PRs whose branch the origin moved get its commit as their head, as a forge follows a pushed branch; `state`
 *  itself when none moved, so a read stays a read. */
const followHeads = (state: ForgeState, ctx: ForgeContext): ForgeState => {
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

/** `gh pr view|checks|diff` with no number targets the PR whose head is the current branch, and one given a branch name
 *  targets that branch's PR: the open one, else the newest closed or merged one, as gh resolves it. Either exits 1 when
 *  the branch has none. */
const resolveBranchPr = (state: ForgeState, args: string[], ctx: ForgeContext): string[] | HandleResult => {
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
  const pr = onBranch.find((row) => row.state === 'open') ?? onBranch.sort((a, b) => b.number - a.number)[0];
  if (!pr) return { state, status: 1, stdout: '', stderr: `no pull requests found for branch "${branch}"\n` };
  return [group, verb, String(pr.number), ...rest.filter((a) => a !== branch)];
};

/** Answers one `gh` argv against `state`; a mutating call returns the new state and a `write` for the log. */
export function handle(given: ForgeState, argv: string[], stdin = '', ctx: ForgeContext = {}): HandleResult {
  const state = followHeads(given, ctx);
  if (argv.length === 2 && argv[0] === 'auth' && argv[1] === 'status') {
    return { state, status: 0, stdout: `github.com\n  ✓ Logged in to github.com account ${state.user?.login ?? 'e2e'} (keyring)\n`, stderr: '' };
  }
  const help = helpText(argv);
  if (help !== undefined) return { state, status: 0, stdout: help, stderr: '' };
  if (argv[0] !== 'api') {
    const args = resolveBranchPr(state, argv.filter((a, i, all) => !REPO_FLAGS.has(a) && !REPO_FLAGS.has(all[i - 1])), ctx);
    if (!Array.isArray(args)) return args;
    const mapped = porcelain(state, args, ctx);
    if (!mapped) return unscripted(state, argv);
    if ('answer' in mapped) return { state, ...mapped.answer };
    const res = handle(state, mapped.argv, mapped.stdin, ctx);
    if (res.status !== 0) return res;
    const out = mapped.render(res.stdout);
    if (out === null) return unscripted(state, argv);
    return mapped.jq === undefined ? { ...res, stdout: out } : (applyJq(res, out, mapped.jq, ctx) ?? unscripted(state, argv));
  }
  const apiFilter = flagValue(argv, '--jq', '-q');
  if (apiFilter !== undefined) {
    // Without a host jq only a plain path is answered, and that is decided before a write is applied.
    if (!ctx.jq && !JQ_PATH.test(apiFilter)) return unscripted(state, argv);
    const res = handle(state, argv.filter((a, i, all) => !JQ_FLAGS.has(a) && !JQ_FLAGS.has(all[i - 1])), stdin, ctx);
    if (res.status === UNSCRIPTED_STATUS) return unscripted(state, argv);
    return res.status === 0 ? (applyJq(res, res.stdout, apiFilter, ctx) ?? unscripted(state, argv)) : res;
  }
  // gh fills `:owner` and `:repo` in an api path from the current repo.
  const req = parseArgv(argv.map((a) => a.replace(/^(\/?repos\/):owner\/:repo(?=[/?]|$)/, `$1${state.repo}`)));
  if (!req) return unscripted(state, argv);
  const { method, path, params } = req;
  const repoPath = state.repo.split('/');
  const [head, owner, repo, kind, id, sub, name] = path;
  const input = (): Record<string, unknown> => req.fields ?? (req.input && stdin.trim() ? (JSON.parse(stdin) as Record<string, unknown>) : {});

  if (method === 'GET' && path.length === 1 && head === 'user') return ok(state, { login: state.user?.login ?? 'e2e' });
  if (method === 'GET' && path.length === 1 && head === 'rate_limit') return ok(state, { resources: { core: RATE_LIMIT }, rate: RATE_LIMIT });
  if (head !== 'repos' || owner !== repoPath[0] || repo !== repoPath[1]) return unscripted(state, argv);
  if (method === 'GET' && path.length === 3) return ok(state, { full_name: state.repo, default_branch: 'main', allow_squash_merge: true, allow_merge_commit: true });

  const issueIndex = kind === 'issues' && id ? state.issues.findIndex((i) => i.number === Number(id)) : -1;
  const prIndex = kind === 'pulls' && id ? state.prs.findIndex((p) => p.number === Number(id)) : -1;

  if (method === 'GET' && kind === 'issues' && path.length === 4) {
    const wantLabels = (params.get('labels') ?? '').split(',').filter(Boolean);
    const rows = state.issues
      .map(issueRow)
      .filter((row) => wantedState(params, row.state))
      .filter((row) => wantLabels.every((l) => labelNames(row).includes(l)));
    return ok(state, page(rows, params));
  }
  if (method === 'GET' && kind === 'issues' && path.length === 5) {
    return issueIndex < 0 ? notFound(state) : ok(state, issueRow(state.issues[issueIndex]));
  }
  if (method === 'GET' && kind === 'pulls' && path.length === 4) {
    // GitHub's `head` filter is `owner:ref`; the fake does not know what a bare ref matches, so that stays unscripted.
    const head = params.get('head');
    if (head !== null && !head.includes(':')) return unscripted(state, argv);
    const [headOwner, headRef] = head === null ? [] : [head.slice(0, head.indexOf(':')), head.slice(head.indexOf(':') + 1)];
    const rows = state.prs
      .map((p) => prRow(p, state.repo))
      .filter((row) => wantedState(params, row.merged_at ? 'closed' : row.state))
      .filter((row) => head === null || (row.head.ref === headRef && (row.head.repo?.full_name ?? state.repo).split('/')[0] === headOwner));
    return ok(state, page(rows.map(({ mergeable: _single, ...listed }) => listed), params));
  }
  if (method === 'GET' && kind === 'pulls' && path.length === 5) {
    return prIndex < 0 ? notFound(state) : ok(state, prRow(state.prs[prIndex], state.repo));
  }
  if (method === 'GET' && kind === 'pulls' && path.length === 6 && sub === 'files') {
    if (prIndex < 0) return notFound(state);
    const files = (state.prFiles?.[id] ?? []).map((filename) => ({ filename }));
    return ok(state, page(files, params));
  }
  if (method === 'GET' && kind === 'pulls' && path.length === 6 && sub === 'reviews') {
    if (prIndex < 0) return notFound(state);
    return ok(state, page(state.reviews?.[id] ?? [], params));
  }
  if (method === 'POST' && kind === 'pulls' && path.length === 6 && sub === 'reviews') {
    if (prIndex < 0) return notFound(state);
    const body = input();
    const existing = state.reviews?.[id] ?? [];
    const reviewState = REVIEW_STATE_BY_EVENT[String(body.event ?? 'COMMENT').toUpperCase()] ?? 'COMMENTED';
    const review: FakeReview = {
      id: existing.length + 1,
      state: reviewState,
      body: String(body.body ?? ''),
      user: { login: state.user?.login ?? 'e2e' },
      submitted_at: FIXED_TIME,
    };
    const next = { ...state, reviews: { ...state.reviews, [id]: [...existing, review] } };
    return ok(next, review, { op: 'pr-review', number: Number(id), state: reviewState, body: review.body });
  }
  if (method === 'PUT' && kind === 'pulls' && path.length === 6 && sub === 'merge') {
    if (prIndex < 0) return notFound(state);
    const body = input();
    const current = prRow(state.prs[prIndex], state.repo);
    if (typeof body.sha === 'string' && body.sha !== current.head.sha) {
      return { state, status: 1, stdout: '', stderr: 'gh: Head branch was modified (HTTP 409)\n' };
    }
    const mergeMethod = String(body.merge_method ?? 'merge');
    const baseSha = ctx.headSha?.(current.base.ref);
    const onOrigin = ctx.merge?.({ number: Number(id), title: current.title, base: current.base.ref, head: current.head.ref, method: mergeMethod });
    if (onOrigin && 'conflict' in onOrigin) return { state, status: 1, stdout: '', stderr: 'gh: Pull Request is not mergeable (HTTP 405)\n' };
    if (onOrigin && 'failed' in onOrigin) {
      return { state, status: 1, stdout: '', stderr: `gh: ${onOrigin.failed} (HTTP 500)\n`, write: { op: 'pr-merge-failed', number: Number(id), reason: onOrigin.failed } };
    }
    const mergeSha = onOrigin?.sha ?? shaOf(`merge-${id}-${current.head.sha}`);
    const next = markPrMerged(state, prIndex, baseSha);
    return ok(next, { sha: mergeSha, merged: true, message: 'Pull Request successfully merged' }, { op: 'pr-merge', number: Number(id), merge_method: mergeMethod, ...(onOrigin ? { base: current.base.ref, merge_sha: mergeSha } : {}) });
  }
  if (method === 'PUT' && kind === 'pulls' && path.length === 6 && sub === 'update-branch') {
    if (prIndex < 0) return notFound(state);
    const body = input();
    const current = prRow(state.prs[prIndex], state.repo);
    if (typeof body.expected_head_sha === 'string' && body.expected_head_sha !== current.head.sha) {
      return { state, status: 1, stdout: '', stderr: 'gh: expected head sha does not match (HTTP 422)\n' };
    }
    const nextSha = shaOf(`${current.head.ref}:${current.head.sha}:updated`);
    const prs = state.prs.map((p, n) =>
      n === prIndex ? { ...p, head: { ...current.head, sha: nextSha }, updated_at: FIXED_TIME } : p,
    );
    const next = { ...state, prs };
    return ok(
      next,
      { message: 'Updating pull request branch.', url: `https://api.github.com/repos/${state.repo}/pulls/${id}` },
      { op: 'pr-update-branch', number: Number(id), expected_head_sha: body.expected_head_sha ?? null, head_sha: nextSha },
    );
  }
  if (method === 'PATCH' && kind === 'pulls' && path.length === 5) {
    if (prIndex < 0) return notFound(state);
    const patch = input();
    const current = prRow(state.prs[prIndex], state.repo);
    const updated: Partial<RestPrRow> & { number: number; title: string } = {
      ...state.prs[prIndex],
      ...(typeof patch.title === 'string' ? { title: patch.title } : {}),
      ...(typeof patch.body === 'string' ? { body: patch.body } : {}),
      ...(typeof patch.state === 'string' ? { state: patch.state } : {}),
      ...(typeof patch.base === 'string' ? { base: { ref: patch.base, repo: current.base?.repo ?? { full_name: state.repo } } } : {}),
    };
    const prs = state.prs.map((p, n) => (n === prIndex ? updated : p));
    return ok({ ...state, prs }, prRow(updated, state.repo), { op: 'pr-edit', number: Number(id), fields: Object.keys(patch) });
  }
  if (method === 'PUT' && kind === 'pulls' && path.length === 6 && sub === 'merge-async') {
    if (prIndex < 0) return notFound(state);
    const body = input();
    // Stricter than the synchronous merge: a request that does not name the reviewed head is a bug of the caller.
    if (body.sha !== prRow(state.prs[prIndex], state.repo).head.sha) {
      return { state, status: 1, stdout: '', stderr: 'gh: Head branch was modified (HTTP 409)\n' };
    }
    const mergeMethod = String(body.merge_method ?? 'squash');
    const configured = state.mergeAsync?.[id];
    if (configured?.status === 'refused') return { state, status: 1, stdout: '', stderr: 'gh: Pull request cannot be merged (HTTP 409)\n' };
    const uuid = configured?.uuid ?? `merge-async-${id}`;
    if (configured?.status === 'failed') {
      const message = configured.message ?? 'merge-async failed';
      return ok(state, { status: 'failed', details: { uuid, message } }, { op: 'pr-merge-async', number: Number(id), merge_method: mergeMethod, uuid });
    }
    if (!configured || configured.status === 'merged' || configured.pollsUntilMerged === 0) {
      const message = configured?.message ?? 'Pull request was merged.';
      const next = markPrMerged(state, prIndex);
      return ok(next, { status: 'merged', details: { uuid, message } }, { op: 'pr-merge-async', number: Number(id), merge_method: mergeMethod, uuid });
    }
    const entry: FakeMergeAsyncEntry = { ...configured, uuid, pollCount: 0, status: 'enqueued' };
    const next = { ...state, mergeAsync: { ...state.mergeAsync, [id]: entry } };
    return ok(next, { status: 'enqueued', details: { uuid, message: configured.message ?? 'Merge enqueued.' } }, { op: 'pr-merge-async', number: Number(id), merge_method: mergeMethod, uuid });
  }
  if (method === 'GET' && kind === 'pulls' && path.length === 7 && sub === 'merge-async') {
    if (prIndex < 0) return notFound(state);
    const entry = state.mergeAsync?.[id];
    if (!entry || entry.uuid !== name) return notFound(state);
    const pollCount = (entry.pollCount ?? 0) + 1;
    const polled = (status = entry.status): ForgeState => ({ ...state, mergeAsync: { ...state.mergeAsync, [id]: { ...entry, pollCount, status } } });
    if (entry.status === 'failed') {
      return ok(polled(), { status: 'failed', details: { uuid: name, message: entry.message ?? 'merge-async failed' } });
    }
    if (entry.status === 'merged' || (entry.pollsUntilMerged !== undefined && pollCount >= entry.pollsUntilMerged)) {
      return ok(markPrMerged(polled('merged'), prIndex), { status: 'merged', details: { uuid: name, message: entry.message ?? 'Pull request was merged.' } });
    }
    return ok(polled('pending'), { status: 'pending', details: { uuid: name, message: entry.message ?? 'Merge in progress.' } });
  }
  // Only a branch's tip sha is modeled: a read by sha wants the commit's files and parents, so it stays unscripted.
  if (method === 'GET' && kind === 'commits' && path.length === 5) {
    const sha = ctx.headSha?.(id) ?? state.branches?.[id];
    return sha === undefined ? unscripted(state, argv) : ok(state, { sha });
  }
  if (method === 'GET' && kind === 'commits' && path.length === 6 && sub === 'check-runs') {
    const runs = state.checkRuns?.[id] ?? [];
    return ok(state, { total_count: runs.length, check_runs: page(runs, params) });
  }
  if (method === 'POST' && kind === 'check-runs' && path.length === 4) {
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
  }
  if (method === 'GET' && kind === 'commits' && path.length === 6 && sub === 'status') {
    const statuses = state.statuses?.[id] ?? [];
    const aggregate = statuses.some((s) => s.state === 'failure' || s.state === 'error')
      ? 'failure'
      : statuses.some((s) => s.state === 'pending')
        ? 'pending'
        : 'success';
    return ok(state, { state: aggregate, statuses: page(statuses, params) });
  }
  if (method === 'GET' && kind === 'actions' && path.length === 5 && id === 'runs' && params.has('head_sha')) {
    const sha = params.get('head_sha') ?? '';
    return ok(state, { workflow_runs: state.workflowRuns?.[sha] ?? [] });
  }
  if (method === 'GET' && kind === 'actions' && path.length === 7 && id === 'runs' && name === 'jobs') {
    return ok(state, { jobs: page(state.workflowJobs?.[sub] ?? [], params) });
  }
  if (method === 'GET' && kind === 'actions' && path.length === 7 && id === 'jobs' && name === 'logs') {
    const log = state.jobLogs?.[sub];
    return log === undefined ? notFound(state) : { state, status: 0, stdout: log, stderr: '' };
  }
  if (method === 'GET' && kind === 'stacks' && path.length === 4) {
    return ok(state, page(state.stacks ?? [], params));
  }

  if (method === 'POST' && kind === 'pulls' && path.length === 4) {
    // `head_sha` is fake-only: the runner's `open-pr` sends it under `track_branch` (`ForgeEventStep` in runner.ts).
    const body = input();
    const number = nextNumber(state);
    const headSha = typeof body.head_sha === 'string' ? body.head_sha : (ctx.headSha?.(String(body.head)) ?? shaOf(`${body.head}`));
    const created = { number, title: String(body.title ?? ''), body: String(body.body ?? ''), head: { ref: String(body.head), sha: headSha, repo: { full_name: state.repo } }, base: { ref: String(body.base), repo: { full_name: state.repo } } };
    const next = { ...state, prs: [...state.prs, created] };
    return ok(next, prRow(created, state.repo), { op: 'pr-create', number, title: created.title, head: created.head.ref, base: created.base.ref, body: created.body });
  }
  // Answers the adapter's owner-decision read (`issueComments`); posted comments are only logged, so a scenario seeds what a read returns.
  if (method === 'GET' && kind === 'issues' && path.length === 6 && sub === 'comments') {
    if (issueIndex < 0 && !state.prs.some((p) => p.number === Number(id))) return notFound(state);
    return ok(state, page(state.comments?.[id] ?? [], params));
  }
  if (kind === 'issues' && path.length === 6 && sub === 'comments' && method === 'POST') {
    if (issueIndex < 0 && !state.prs.some((p) => p.number === Number(id))) return notFound(state);
    return ok(state, { id: 1, body: String(input().body ?? '') }, { op: 'comment', number: Number(id), body: String(input().body ?? '') });
  }
  // The fake keeps no repo label registry: every create succeeds, so an "already exists" 422 is never scripted.
  if (method === 'POST' && kind === 'labels' && path.length === 4) {
    const body = input();
    return ok(state, body, { op: 'label-create', name: String(body.name ?? '') });
  }
  if (kind === 'issues' && path.length === 6 && sub === 'labels' && method === 'POST') {
    if (issueIndex < 0) return notFound(state);
    const added = (input().labels as string[] | undefined) ?? [];
    const row = state.issues[issueIndex];
    const labels = [...new Set([...labelNames(row), ...added])];
    const issues = state.issues.map((i, n) => (n === issueIndex ? { ...i, labels } : i));
    return ok({ ...state, issues }, labels.map((n) => ({ name: n })), { op: 'label-add', number: Number(id), labels: added });
  }
  if (kind === 'issues' && path.length === 7 && sub === 'labels' && method === 'DELETE') {
    if (issueIndex < 0) return notFound(state);
    const labels = labelNames(state.issues[issueIndex]).filter((l) => l !== name);
    const issues = state.issues.map((i, n) => (n === issueIndex ? { ...i, labels } : i));
    return ok({ ...state, issues }, labels.map((n) => ({ name: n })), { op: 'label-remove', number: Number(id), label: name });
  }
  if (kind === 'issues' && path.length === 6 && sub === 'assignees' && (method === 'POST' || method === 'DELETE')) {
    if (issueIndex < 0) return notFound(state);
    const users = (input().assignees as string[] | undefined) ?? [];
    const current = (state.issues[issueIndex].assignees ?? []).map((a) => a.login);
    const logins = method === 'POST' ? [...new Set([...current, ...users])] : current.filter((u) => !users.includes(u));
    const issues = state.issues.map((i, n) => (n === issueIndex ? { ...i, assignees: logins.map((login) => ({ login })) } : i));
    return ok({ ...state, issues }, issueRow(issues[issueIndex]), { op: method === 'POST' ? 'assign' : 'unassign', number: Number(id), assignees: users });
  }
  if (kind === 'issues' && path.length === 5 && method === 'PATCH') {
    if (issueIndex < 0) return notFound(state);
    const patch = input();
    const issues = state.issues.map((i, n) => (n === issueIndex ? { ...i, ...patch } : i));
    return ok({ ...state, issues }, issueRow(issues[issueIndex]), { op: 'issue-edit', number: Number(id), fields: Object.keys(patch) });
  }
  return unscripted(state, argv);
}
