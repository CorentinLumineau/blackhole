import { createHash } from 'node:crypto';
import type { RestIssueRow, RestPrRow } from '../forge-adapter/github-rest.ts';

// A stateful fake of the GitHub REST surface the adapter calls through `gh api` (ADR-053 D1). It is
// the in-process sibling of `campaign-status/forge-fake.ts`: that one scripts reads for the status
// page, this one also remembers writes so a scenario can run several scripts against one forge.
// `handle` is pure over the state; `scripts/e2e-forge.ts` does the file I/O around it.

/** Keys `mapRestIssue` reads; the fake's rows carry exactly these (contract-tested against a recorded real row). */
export const ISSUE_ROW_KEYS = ['number', 'title', 'body', 'labels', 'milestone', 'state', 'updated_at', 'assignees'] as const;
/** Keys `mapRestPr` reads. */
export const PR_ROW_KEYS = ['number', 'title', 'body', 'head', 'base', 'draft', 'created_at', 'updated_at', 'state', 'merged_at', 'labels', 'mergeable'] as const;

export type ForgeState = {
  repo: string;
  user?: { login: string };
  issues: Array<Partial<RestIssueRow> & { number: number; title: string }>;
  prs: Array<Partial<RestPrRow> & { number: number; title: string }>;
};

export type ForgeWrite = { op: string; [detail: string]: unknown };

export type HandleResult = { state: ForgeState; status: number; stdout: string; stderr: string; write?: ForgeWrite };

/** Exit status of an argv the fake does not script: the caller must not guess an answer. */
export const UNSCRIPTED_STATUS = 97;

const FIXED_TIME = '2026-01-01T00:00:00Z';

export const issueRow = (partial: ForgeState['issues'][number]): RestIssueRow => ({
  number: partial.number,
  title: partial.title,
  body: partial.body ?? '',
  labels: (partial.labels ?? []).map((l) => (typeof l === 'string' ? { name: l } : l)),
  milestone: partial.milestone ?? null,
  state: partial.state ?? 'open',
  updated_at: partial.updated_at ?? FIXED_TIME,
  assignees: partial.assignees ?? [],
});

/** A deterministic 40-hex head sha, so a rerun opens the same PR. */
const shaOf = (seed: string): string => createHash('sha1').update(seed).digest('hex');

export const prRow = (partial: ForgeState['prs'][number], repo: string): RestPrRow => ({
  number: partial.number,
  title: partial.title,
  body: partial.body ?? '',
  head: partial.head ?? { ref: `branch-${partial.number}`, sha: shaOf(`pr-${partial.number}`), repo: { full_name: repo } },
  base: partial.base ?? { ref: 'main', repo: { full_name: repo } },
  draft: partial.draft ?? false,
  created_at: partial.created_at ?? FIXED_TIME,
  updated_at: partial.updated_at ?? FIXED_TIME,
  state: partial.state ?? 'open',
  merged_at: partial.merged_at ?? null,
  labels: (partial.labels ?? []).map((l) => (typeof l === 'string' ? { name: l } : l)),
  mergeable: partial.mergeable ?? null,
});

type Parsed = { method: string; path: string[]; params: URLSearchParams; input: boolean };

/** `gh api [-X METHOD] <endpoint> [--input -]`, the only shape the adapter spawns; anything else is null. */
const parseArgv = (argv: string[]): Parsed | null => {
  if (argv[0] !== 'api') return null;
  let method = 'GET';
  let endpoint: string | null = null;
  let input = false;
  for (let i = 1; i < argv.length; i++) {
    if (argv[i] === '-X') method = argv[++i] ?? '';
    else if (argv[i] === '--input') {
      if (argv[++i] !== '-') return null;
      input = true;
    } else if (endpoint === null) endpoint = argv[i];
    else return null;
  }
  if (endpoint === null) return null;
  const url = new URL(endpoint, 'http://forge.invalid/');
  return { method, path: url.pathname.split('/').filter(Boolean).map(decodeURIComponent), params: url.searchParams, input };
};

const ok = (state: ForgeState, body: unknown, write?: ForgeWrite): HandleResult => ({ state, status: 0, stdout: `${JSON.stringify(body)}\n`, stderr: '', write });
const notFound = (state: ForgeState): HandleResult => ({ state, status: 1, stdout: '', stderr: 'gh: Not Found (HTTP 404)\n' });
const unscripted = (state: ForgeState, argv: string[]): HandleResult => ({
  state,
  status: UNSCRIPTED_STATUS,
  stdout: '',
  stderr: `e2e fake forge: unscripted argv: ${argv.join(' ')}\n`,
  write: { op: 'unscripted', argv },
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

/** Answers one `gh` argv against `state`; a mutating call returns the new state and a `write` for the log. */
export function handle(state: ForgeState, argv: string[], stdin = ''): HandleResult {
  const req = parseArgv(argv);
  if (!req) return unscripted(state, argv);
  const { method, path, params } = req;
  const repoPath = state.repo.split('/');
  const [head, owner, repo, kind, id, sub, name] = path;
  const input = (): Record<string, unknown> => (req.input && stdin.trim() ? (JSON.parse(stdin) as Record<string, unknown>) : {});

  if (method === 'GET' && path.length === 1 && head === 'user') return ok(state, { login: state.user?.login ?? 'e2e' });
  if (head !== 'repos' || owner !== repoPath[0] || repo !== repoPath[1]) return unscripted(state, argv);
  if (method === 'GET' && path.length === 3) return ok(state, { full_name: state.repo, default_branch: 'main' });

  const issueIndex = kind === 'issues' && id ? state.issues.findIndex((i) => i.number === Number(id)) : -1;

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
    const rows = state.prs.map((p) => prRow(p, state.repo)).filter((row) => wantedState(params, row.merged_at ? 'closed' : row.state));
    return ok(state, page(rows, params));
  }
  if (method === 'GET' && kind === 'pulls' && path.length === 5) {
    const found = state.prs.find((p) => p.number === Number(id));
    return found ? ok(state, prRow(found, state.repo)) : notFound(state);
  }

  if (method === 'POST' && kind === 'pulls' && path.length === 4) {
    const body = input();
    const number = nextNumber(state);
    const created = { number, title: String(body.title ?? ''), body: String(body.body ?? ''), head: { ref: String(body.head), sha: shaOf(`${body.head}`), repo: { full_name: state.repo } }, base: { ref: String(body.base), repo: { full_name: state.repo } } };
    const next = { ...state, prs: [...state.prs, created] };
    return ok(next, prRow(created, state.repo), { op: 'pr-create', number, title: created.title, head: created.head.ref, base: created.base.ref, body: created.body });
  }
  if (kind === 'issues' && path.length === 6 && sub === 'comments' && method === 'POST') {
    if (issueIndex < 0 && !state.prs.some((p) => p.number === Number(id))) return notFound(state);
    return ok(state, { id: 1, body: String(input().body ?? '') }, { op: 'comment', number: Number(id), body: String(input().body ?? '') });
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
  if (kind === 'issues' && path.length === 5 && method === 'PATCH') {
    if (issueIndex < 0) return notFound(state);
    const patch = input();
    const issues = state.issues.map((i, n) => (n === issueIndex ? { ...i, ...patch } : i));
    return ok({ ...state, issues }, issueRow(issues[issueIndex]), { op: 'issue-edit', number: Number(id), fields: Object.keys(patch) });
  }
  return unscripted(state, argv);
}
