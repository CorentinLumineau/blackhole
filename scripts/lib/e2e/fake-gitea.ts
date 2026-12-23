import { handle, UNSCRIPTED_STATUS, type ForgeState, type HandleResult } from './fake-forge.ts';

// The Gitea face of the fake forge (ADR-053 D1): answers the `gt` argv the production Gitea adapter builds
// (`scripts/lib/forge-adapter/gt-cli.ts`) from the same state the `gh` shim reads. It maps a `gt api` call onto the
// GitHub-shaped REST handlers and reshapes the two things Gitea words differently: `limit=` for the page size and
// `status` for a commit status's state. Any other argv exits 97.

/** What `gt --version` prints; the adapter refuses a `gt` whose version text lacks `gitea.com/gitea/cli`. */
const VERSION_TEXT = 'gt version 0.0.0-e2e (gitea.com/gitea/cli)\n';

/** The one login the fake `gt` holds: the host of the Gitea scenarios' origin. */
const LOGINS = [{ host: 'https://gitea.e2e.invalid', user: 'e2e', active: true, credential_available: true, verified: true }];

const unscripted = (state: ForgeState, argv: string[]): HandleResult => ({
  state,
  status: UNSCRIPTED_STATUS,
  stdout: '',
  stderr: `e2e fake forge: unscripted argv: gt ${argv.join(' ')}\n`,
  write: { op: 'unscripted', argv: ['gt', ...argv] },
});

type GtApi = { method: string; endpoint: string; input: boolean };

/** `api -i -X <METHOD> <endpoint> [--input -]`, the only shape `runGtApi` spawns; anything else is null. */
const parseGtApi = (argv: string[]): GtApi | null => {
  if (argv[0] !== 'api') return null;
  let method = 'GET';
  let endpoint: string | null = null;
  let input = false;
  for (let i = 1; i < argv.length; i++) {
    if (argv[i] === '-i') continue;
    if (argv[i] === '-X') method = argv[++i] ?? '';
    else if (argv[i] === '--input') {
      if (argv[++i] !== '-') return null;
      input = true;
    } else if (endpoint === null) endpoint = argv[i];
    else return null;
  }
  return endpoint === null ? null : { method, endpoint, input };
};

/** Gitea pages with `limit`; the GitHub handlers page with `per_page`. A `size` asks for the whole list: one page of that size, from page 1. */
const withPerPage = (endpoint: string, size?: number): string => {
  const url = new URL(endpoint, 'http://forge.invalid/');
  if (size !== undefined) url.searchParams.set('page', '1');
  const limit = url.searchParams.get('limit');
  url.searchParams.delete('limit');
  const wanted = size ?? (limit === null ? null : Number(limit));
  if (wanted !== null) url.searchParams.set('per_page', String(wanted));
  return `${url.pathname.replace(/^\//, '')}${url.search}`;
};

const COMMIT_STATUS = /^repos\/[^/]+\/[^/]+\/commits\/[^/]+\/status$/;

/** A GitHub-shaped combined status becomes Gitea's: each row's `state` is `status`. */
const giteaStatuses = (stdout: string): string => {
  const body = JSON.parse(stdout) as { statuses?: Array<{ state?: string }> };
  const statuses = (body.statuses ?? []).map((row) => ({ ...row, status: row.state }));
  return `${JSON.stringify({ ...body, statuses, total_count: statuses.length })}\n`;
};

/** Answers one `gt` argv against `state`; `stderr` carries the response headers, as `gt api -i` prints them. */
export function handleGitea(state: ForgeState, argv: string[], stdin = ''): HandleResult {
  if (argv.length === 1 && argv[0] === '--version') return { state, status: 0, stdout: VERSION_TEXT, stderr: '' };
  if (argv[0] === 'auth' && argv[1] === 'status' && argv[2] === '--json') return { state, status: 0, stdout: `${JSON.stringify(LOGINS)}\n`, stderr: '' };
  const req = parseGtApi(argv);
  if (!req) return unscripted(state, argv);
  const ghArgv = (endpoint: string): string[] => ['api', '-X', req.method, endpoint, ...(req.input ? ['--input', '-'] : [])];
  const res = handle(state, ghArgv(withPerPage(req.endpoint)), stdin);
  if (res.status === UNSCRIPTED_STATUS) return unscripted(state, argv);
  if (res.status !== 0) return res;
  const path = new URL(req.endpoint, 'http://forge.invalid/').pathname.replace(/^\//, '');
  if (req.method === 'GET' && COMMIT_STATUS.test(path)) return { ...res, stdout: giteaStatuses(res.stdout), stderr: 'HTTP/1.1 200 OK\n' };
  if (req.method !== 'GET' || !Array.isArray(JSON.parse(res.stdout))) return { ...res, stderr: 'HTTP/1.1 200 OK\n' };
  const all = handle(state, ghArgv(withPerPage(req.endpoint, 100000)), stdin);
  return { ...res, stderr: `HTTP/1.1 200 OK\nX-Total-Count: ${(JSON.parse(all.stdout) as unknown[]).length}\n` };
}
