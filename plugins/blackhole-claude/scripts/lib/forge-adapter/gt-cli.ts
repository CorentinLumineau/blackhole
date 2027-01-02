import { spawnSync } from 'child_process';
import { errorLine } from '../error-line.ts';
import { detectForgeFromOrigin, readOriginUrl, repoPathFromOrigin } from '../forge-detection.ts';
import {
  createConcurrencyGate,
  FORGE_CLI_MAX_BUFFER,
  forgeSpawnFailure,
  parseForgeJson,
  resolveForgeTimeoutMs,
  spawnForgeAsync,
  toForgeSpawnResult,
  type ForgeSpawnResult,
} from './spawn.ts';

export type GtSpawnResult = ForgeSpawnResult;

export const DEFAULT_GT_CONCURRENCY = 6;

const gtGate = createConcurrencyGate('gt', DEFAULT_GT_CONCURRENCY);

export function getGtConcurrencyLimit(): number {
  return gtGate.getLimit();
}

export function setGtConcurrencyLimit(limit: number): void {
  gtGate.setLimit(limit);
}

/** Marker `gt --version` prints for Gitea's CLI; Graphite's unrelated `gt` does not carry it. */
const GITEA_CLI_ID = 'gitea.com/gitea/cli';

/** Blocking `gt` spawn for synchronous call chains; `spawnGtAsync` is its non-blocking twin (ADR-027, ADR-066). `host` is the instance to call; without it `gt` picks one itself. */
function spawnGt(args: string[], input?: string, host?: string | null, timeoutMs?: number): GtSpawnResult {
  const options: { encoding: 'utf-8'; maxBuffer: number; timeout: number; env: NodeJS.ProcessEnv; input?: string } = {
    encoding: 'utf-8',
    maxBuffer: FORGE_CLI_MAX_BUFFER,
    timeout: resolveForgeTimeoutMs(timeoutMs),
    env: host ? { ...process.env, GITEA_CLI_HOST: host } : process.env,
  };
  if (input !== undefined) options.input = input;
  return toForgeSpawnResult('gt', args, spawnSync('gt', args, options));
}

/** Non-blocking counterpart to `spawnGt`, bounded by `gtGate` so `Promise.all` bursts overlap on the event loop. */
function spawnGtAsync(
  args: string[],
  input?: string,
  host?: string | null,
  options?: { timeoutMs?: number; maxBuffer?: number; killGraceMs?: number },
): Promise<GtSpawnResult> {
  return spawnForgeAsync('gt', args, gtGate, {
    input,
    timeoutMs: options?.timeoutMs,
    maxBuffer: options?.maxBuffer,
    killGraceMs: options?.killGraceMs,
    ...(host ? { env: { ...process.env, GITEA_CLI_HOST: host } } : {}),
  });
}

const GRAPHITE_CLASH = 'the `gt` on PATH is not Gitea\'s CLI (no gitea.com/gitea/cli in `gt --version`; Graphite also ships a `gt`) — install Gitea\'s CLI from https://gitea.com/gitea/cli';
const NOT_FOUND = 'Gitea CLI (gt) not found — install it from https://gitea.com/gitea/cli and run `gt auth login --host URL`';

let identityVerified = false;
let identityInflight: Promise<Identity> | null = null;
/** The instance picked for each named host or checkout; null leaves the choice to `gt`. */
const pickedHosts = new Map<string, string | null>();
const pickedHostInflight = new Map<string, Promise<string | null>>();

/** Test seam: forgets a memoized identity pass and every picked instance. */
export function resetGtIdentityCache(): void {
  identityVerified = false;
  identityInflight = null;
  pickedHosts.clear();
  pickedHostInflight.clear();
}

type Identity = { ok: true } | { ok: false; detail: string; missing?: boolean };

const VERSION_ARGS = ['--version'];

/** Only a `gt` that answered can be foreign; one that gave no answer is reported as the failed call it is. */
const interpretIdentity = (result: GtSpawnResult): Identity => {
  if (result.error?.code === 'ENOENT') return { ok: false, detail: NOT_FOUND, missing: true };
  const output = `${result.stdout}\n${result.stderr}`;
  if (output.includes(GITEA_CLI_ID)) return { ok: true };
  const unanswered = result.error !== null || (result.status !== 0 && !output.trim());
  return { ok: false, detail: unanswered ? failure(VERSION_ARGS, result).message : GRAPHITE_CLASH };
};

function checkIdentity(): Identity {
  return interpretIdentity(spawnGt(VERSION_ARGS));
}

async function checkIdentityAsync(): Promise<Identity> {
  return interpretIdentity(await spawnGtAsync(VERSION_ARGS));
}

/** Refuses a foreign `gt` before any forge argument or body reaches it; only a pass is memoized. */
function ensureGiteaGt(): void {
  if (identityVerified) return;
  const identity = checkIdentity();
  if (!identity.ok) throw new Error(identity.detail);
  identityVerified = true;
}

/** Async counterpart to `ensureGiteaGt`: concurrent callers share one in-flight `--version` probe; only a pass is memoized. */
async function ensureGiteaGtAsync(): Promise<void> {
  if (identityVerified) return;
  const pending = (identityInflight ??= checkIdentityAsync().finally(() => {
    identityInflight = null;
  }));
  const identity = await pending;
  if (!identity.ok) throw new Error(identity.detail);
  identityVerified = true;
}

const failure = (args: string[], result: GtSpawnResult, timeoutMs?: number): Error =>
  result.error?.code === 'ETIMEDOUT' || !(result.stderr.trim() || result.stdout.trim())
    ? forgeSpawnFailure(result, `gt ${args.join(' ')} failed`, timeoutMs)
    : new Error([result.stderr.trim(), result.stdout.trim()].filter(Boolean).join('\n'));

/**
 * The repository a call is for, as `owner/name` or `host/owner/name`, and the checkout whose origin
 * names the instance when `repo` does not (the working directory by default).
 */
export type GtTarget = { repo: string; checkout?: string };

/** An instance as the config or the origin names it. An SSH origin may use another port than the web address the login carries. */
type NamedInstance = { host: string; ssh: boolean };

type GtAuthEntry = { host?: string; user?: string; active?: boolean; credential_available?: boolean };

const normalizeHost = (host: string): string => host.trim().replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/\/+$/, '').toLowerCase();

const hostname = (host: string): string => normalizeHost(host).split(/[:/]/)[0];

const LOGIN_HINT = 'run `gt auth login --host URL`';

const namedHost = (repo: string): string => repo.split('/').slice(0, -2).join('/');

function namedInstance({ repo, checkout = process.cwd() }: GtTarget): NamedInstance | null {
  const named = namedHost(repo);
  if (named) return { host: named, ssh: false };
  const origin = readOriginUrl(checkout);
  const parsed = repoPathFromOrigin(origin);
  if (!origin || !parsed) return null;
  const forge = detectForgeFromOrigin(origin);
  if (forge && forge !== 'gitea') return null;
  // An instance served under a sub-path keeps it in front of `owner/name`.
  return { host: [parsed.host, ...parsed.path.split('/').slice(0, -2)].join('/'), ssh: !/^https?:/i.test(origin) };
}

/** Those of `hosts` that can be `instance`: the same address, or for an SSH origin, which says nothing of the web port, every one with its hostname. */
const hostsOf = (hosts: string[], { host, ssh }: NamedInstance): string[] =>
  hosts.filter((h) => (ssh ? hostname(h) === hostname(host) : normalizeHost(h) === normalizeHost(host)));

const AUTH_STATUS_ARGS = ['auth', 'status', '--json', 'host,user,active,credential_available,verified'];

const parseLogins = (status: GtSpawnResult): GtAuthEntry[] => {
  try {
    if (status.status !== 0) throw failure(AUTH_STATUS_ARGS, status);
    const parsed: unknown = JSON.parse(status.stdout);
    return Array.isArray(parsed) ? (parsed as GtAuthEntry[]) : [];
  } catch (error) {
    console.error(`gt logins not read: ${errorLine(error)}`);
    return [];
  }
};

/** The logins `gt` holds. A list it could not give reads as none, and its reason goes to stderr: the callers only say that a login is missing. */
function readLogins(): GtAuthEntry[] {
  return parseLogins(spawnGt(AUTH_STATUS_ARGS));
}

async function readLoginsAsync(): Promise<GtAuthEntry[]> {
  return parseLogins(await spawnGtAsync(AUTH_STATUS_ARGS));
}

const targetKey = (target: GtTarget): string => namedHost(target.repo) || `checkout ${target.checkout ?? process.cwd()}`;

/**
 * The instance `gt` must be told to call for `target`, as its login spells it; null when nothing
 * names one. Throws when `gt` holds no login for the named instance: its own choice (the default
 * host, or the only login) could be another forge that has a repository of the same name.
 */
function hostFor(target: GtTarget): string | null {
  const key = targetKey(target);
  const known = pickedHosts.get(key);
  if (known !== undefined) return known;
  const instance = namedInstance(target);
  const host = instance && pickHostFrom(instance, () => readLogins());
  pickedHosts.set(key, host);
  return host;
}

async function hostForAsync(target: GtTarget): Promise<string | null> {
  const key = targetKey(target);
  const known = pickedHosts.get(key);
  if (known !== undefined) return known;
  const existing = pickedHostInflight.get(key);
  if (existing) return existing;
  const pending = (async () => {
    const instance = namedInstance(target);
    const host = instance ? await pickHostAsync(instance) : null;
    pickedHosts.set(key, host);
    return host;
  })().finally(() => {
    pickedHostInflight.delete(key);
  });
  pickedHostInflight.set(key, pending);
  return pending;
}

function resolveTokenHost(instance: NamedInstance): { handled: true; host: string | null } | { handled: false; chosen?: string } {
  const { GITEA_CLI_HOST, GITEA_INSTANCE_URL, GITEA_SERVER_URL, GITHUB_SERVER_URL, GITEA_ACTIONS, GITEA_TOKEN } = process.env;
  const chosen = GITEA_CLI_HOST || GITEA_INSTANCE_URL;
  if (!GITEA_TOKEN) return { handled: false, chosen };
  // `gt` sends this token to whatever instance it is given, so it may only be given the token's own.
  const tokenHost = chosen || GITEA_SERVER_URL || (GITEA_ACTIONS && GITHUB_SERVER_URL);
  if (!tokenHost) return { handled: true, host: null };
  const [own] = hostsOf([tokenHost], instance);
  if (!own) throw new Error(`GITEA_TOKEN is for ${tokenHost}, not for ${instance.host}`);
  return { handled: true, host: own };
}

function pickHostFromLogins(instance: NamedInstance, logins: GtAuthEntry[], chosen?: string): string {
  const hosts = [...new Set(logins.flatMap((e) => (typeof e.host === 'string' ? [e.host] : [])))];
  const own = hostsOf(hosts, instance);
  // The instance the user set for `gt` picks one of several logins an SSH origin fits. It is free to name any other login only
  // when none fits, as with an alias or a host of its own for SSH.
  const [host] = instance.ssh && own.length !== 1 ? (chosen ? hostsOf(own.length ? own : hosts, { host: chosen, ssh: false }) : []) : own;
  if (!host) throw new Error(`no gt login for ${instance.host} — ${LOGIN_HINT}, or name the instance in config.json as "repo": "host/owner/name"`);
  return host;
}

function pickHostFrom(instance: NamedInstance, getLogins: () => GtAuthEntry[]): string | null {
  const token = resolveTokenHost(instance);
  if (token.handled) return token.host;
  return pickHostFromLogins(instance, getLogins(), token.chosen);
}

async function pickHostAsync(instance: NamedInstance): Promise<string | null> {
  const token = resolveTokenHost(instance);
  if (token.handled) return token.host;
  return pickHostFromLogins(instance, await readLoginsAsync(), token.chosen);
}

/** `repo` with the host of `named` (`host/owner/name`) in front, unless it has its own or `named` has none. */
export const withHostOf = (named: string, repo: string): string => (namedHost(repo) || !namedHost(named) ? repo : `${namedHost(named)}/${repo}`);

/** `repo` with the login `hostFor` picks for it in front, scheme included, for a command that is only printed; unchanged when none can be told. */
export function qualifiedRepo(target: GtTarget): string {
  try {
    ensureGiteaGt();
    const host = hostFor(target);
    return host ? `${host.replace(/\/+$/, '')}/${target.repo.split('/').slice(-2).join('/')}` : target.repo;
  } catch {
    // printing a plan needs no login; the call that carries it out reports what is missing
    return target.repo;
  }
}

export function runGt(args: string[], target?: GtTarget): GtSpawnResult {
  ensureGiteaGt();
  return spawnGt(args, undefined, target && hostFor(target));
}

export async function runGtAsync(
  args: string[],
  target?: GtTarget,
  options?: { timeoutMs?: number; maxBuffer?: number; killGraceMs?: number },
): Promise<GtSpawnResult> {
  await ensureGiteaGtAsync();
  const host = target ? await hostForAsync(target) : null;
  return spawnGtAsync(args, undefined, host, options);
}

export type GtApiMethod = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

export type GtApiResult = { body: string; headers: string };

/**
 * One Gitea REST v1 call through `gt api`. The JSON body travels on stdin, never in argv. Response
 * headers (`X-Total-Count`) come back on stderr, so a caller can tell a short page from the last
 * one. `gt api` exits non-zero on a non-2xx reply and the thrown text keeps `HTTP <code>`.
 * `target` picks the instance (`hostFor`).
 */
export function runGtApi(method: GtApiMethod, endpoint: string, body?: unknown, target?: GtTarget, options?: { timeoutMs?: number }): GtApiResult {
  ensureGiteaGt();
  const args = ['api', '-i', '-X', method, endpoint];
  if (body !== undefined) args.push('--input', '-');
  const result = spawnGt(args, body === undefined ? undefined : JSON.stringify(body), target && hostFor(target), options?.timeoutMs);
  if (result.status !== 0) throw failure(args, result, options?.timeoutMs);
  return { body: result.stdout, headers: result.stderr };
}

export function runGtApiJson<T>(
  method: GtApiMethod,
  endpoint: string,
  body?: unknown,
  target?: GtTarget,
  options?: { timeoutMs?: number },
): { data: T; headers: string } {
  const { body: text, headers } = runGtApi(method, endpoint, body, target, options);
  return { data: parseForgeJson<T>(text, `gt api ${method} ${endpoint}`) as T, headers };
}

/** Async counterpart to `runGtApi`, allowing concurrent `gt api` calls under `gtGate`. */
export async function runGtApiAsync(
  method: GtApiMethod,
  endpoint: string,
  body?: unknown,
  target?: GtTarget,
  options?: { timeoutMs?: number; maxBuffer?: number; killGraceMs?: number },
): Promise<GtApiResult> {
  await ensureGiteaGtAsync();
  const host = target ? await hostForAsync(target) : null;
  const args = ['api', '-i', '-X', method, endpoint];
  if (body !== undefined) args.push('--input', '-');
  const result = await spawnGtAsync(args, body === undefined ? undefined : JSON.stringify(body), host, options);
  if (result.status !== 0) throw failure(args, result, options?.timeoutMs);
  return { body: result.stdout, headers: result.stderr };
}

export async function runGtApiJsonAsync<T>(
  method: GtApiMethod,
  endpoint: string,
  body?: unknown,
  target?: GtTarget,
  options?: { timeoutMs?: number; maxBuffer?: number; killGraceMs?: number },
): Promise<{ data: T; headers: string }> {
  const { body: text, headers } = await runGtApiAsync(method, endpoint, body, target, options);
  return { data: parseForgeJson<T>(text, `gt api ${method} ${endpoint}`) as T, headers };
}

export type GtProbe = { ok: true } | { ok: false; detail: string };

/**
 * The one readiness check for Gitea's `gt`, shared by `authStatus` and the doctor: the binary is
 * present, it is Gitea's and not Graphite's, and a credential exists (for the instance of `target` when one is named).
 */
export function probeGt(target?: GtTarget): GtProbe {
  const identity = checkIdentity();
  if (!identity.ok) return { ok: false, detail: identity.detail };
  let host: string | null;
  try {
    host = target ? hostFor(target) : null;
  } catch (error) {
    return { ok: false, detail: (error as Error).message };
  }
  const entries = readLogins().filter((e) => !host || (typeof e.host === 'string' && normalizeHost(e.host) === normalizeHost(host)));
  if (!entries.some((e) => e.active === true && e.credential_available === true)) {
    return { ok: false, detail: `no active gt login with a credential${host ? ` for ${host}` : ''} — ${LOGIN_HINT}` };
  }
  return { ok: true };
}
