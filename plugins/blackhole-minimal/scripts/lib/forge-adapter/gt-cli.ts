import { spawnSync } from 'child_process';
import { FORGE_CLI_MAX_BUFFER, resolveForgeTimeoutMs, toForgeSpawnResult, type ForgeSpawnResult } from './spawn.ts';

export type GtSpawnResult = ForgeSpawnResult;

/** Marker `gt --version` prints for Gitea's CLI; Graphite's unrelated `gt` does not carry it. */
const GITEA_CLI_ID = 'gitea.com/gitea/cli';

/** Sole `gt` spawn site for the Gitea forge backend (ADR-027, ADR-066). */
function spawnGt(args: string[], input?: string, timeoutMs?: number): GtSpawnResult {
  const options: { encoding: 'utf-8'; maxBuffer: number; timeout: number; env: NodeJS.ProcessEnv; input?: string } = {
    encoding: 'utf-8',
    maxBuffer: FORGE_CLI_MAX_BUFFER,
    timeout: resolveForgeTimeoutMs(timeoutMs),
    env: process.env,
  };
  if (input !== undefined) options.input = input;
  return toForgeSpawnResult('gt', args, spawnSync('gt', args, options));
}

const GRAPHITE_CLASH = 'the `gt` on PATH is not Gitea\'s CLI (no gitea.com/gitea/cli in `gt --version`; Graphite also ships a `gt`) — install Gitea\'s CLI from https://gitea.com/gitea/cli';
const NOT_FOUND = 'Gitea CLI (gt) not found — install it from https://gitea.com/gitea/cli and run `gt auth login --host URL`';

let identityVerified = false;

/** Test seam: forgets a memoized identity pass. */
export function resetGtIdentityCache(): void {
  identityVerified = false;
}

type Identity = { ok: true } | { ok: false; detail: string; missing?: boolean };

function checkIdentity(): Identity {
  const result = spawnGt(['--version']);
  if (result.error?.code === 'ENOENT') return { ok: false, detail: NOT_FOUND, missing: true };
  if (!`${result.stdout}\n${result.stderr}`.includes(GITEA_CLI_ID)) return { ok: false, detail: GRAPHITE_CLASH };
  return { ok: true };
}

/** Refuses a foreign `gt` before any forge argument or body reaches it; only a pass is memoized. */
function ensureGiteaGt(): void {
  if (identityVerified) return;
  const identity = checkIdentity();
  if (!identity.ok) throw new Error(identity.detail);
  identityVerified = true;
}

const failure = (args: string[], result: GtSpawnResult): Error =>
  new Error([result.stderr.trim(), result.stdout.trim()].filter(Boolean).join('\n') || `gt ${args.join(' ')} failed`);

export function runGt(args: string[]): GtSpawnResult {
  ensureGiteaGt();
  return spawnGt(args);
}

export function runGtText(args: string[]): string {
  const result = runGt(args);
  if (result.status !== 0) throw failure(args, result);
  return result.stdout;
}

export type GtApiMethod = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

export type GtApiResult = { body: string; headers: string };

/**
 * One Gitea REST v1 call through `gt api`. The JSON body travels on stdin, never in argv. Response
 * headers (`X-Total-Count`) come back on stderr, so a caller can tell a short page from the last
 * one. `gt api` exits non-zero on a non-2xx reply and the thrown text keeps `HTTP <code>`.
 */
export function runGtApi(method: GtApiMethod, endpoint: string, body?: unknown): GtApiResult {
  ensureGiteaGt();
  const args = ['api', '-i', '-X', method, endpoint];
  if (body !== undefined) args.push('--input', '-');
  const result = spawnGt(args, body === undefined ? undefined : JSON.stringify(body));
  if (result.status !== 0) throw failure(args, result);
  return { body: result.stdout, headers: result.stderr };
}

export function runGtApiJson<T>(method: GtApiMethod, endpoint: string, body?: unknown): { data: T; headers: string } {
  const { body: text, headers } = runGtApi(method, endpoint, body);
  return { data: (text.trim() ? JSON.parse(text) : null) as T, headers };
}

export type GtProbe = { ok: true } | { ok: false; detail: string };

type GtAuthEntry = { host?: string; user?: string; active?: boolean; credential_available?: boolean };

const normalizeHost = (host: string): string => host.trim().replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/\/+$/, '').toLowerCase();

const LOGIN_HINT = 'run `gt auth login --host URL`';

/**
 * The one readiness check for Gitea's `gt`, shared by `authStatus` and the doctor: the binary is
 * present, it is Gitea's and not Graphite's, and a credential exists (for `host` when it is known).
 */
export function probeGt(host?: string | null): GtProbe {
  const identity = checkIdentity();
  if (!identity.ok) return { ok: false, detail: identity.detail };
  const status = spawnGt(['auth', 'status', '--json', 'host,user,active,credential_available,verified']);
  let entries: GtAuthEntry[] = [];
  if (status.status === 0) {
    try {
      const parsed: unknown = JSON.parse(status.stdout);
      if (Array.isArray(parsed)) entries = parsed as GtAuthEntry[];
    } catch {
      // unparseable output reads as "not logged in", the same as an empty list
    }
  }
  if (host) {
    const wanted = normalizeHost(host);
    const forHost = entries.filter((e) => typeof e.host === 'string' && normalizeHost(e.host) === wanted);
    if (forHost.length === 0) return { ok: false, detail: `no gt login for ${host} — ${LOGIN_HINT}` };
    entries = forHost;
  }
  if (!entries.some((e) => e.active === true && e.credential_available === true)) {
    return { ok: false, detail: `no active gt login with a credential — ${LOGIN_HINT}` };
  }
  return { ok: true };
}
