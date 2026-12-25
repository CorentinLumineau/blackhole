import path from 'node:path';
import { readJsonFile } from '../fs.ts';
import { runGhApi, type GhSpawnResult } from '../forge-adapter/cli.ts';
import { isUnavailable } from '../forge-adapter/dependencies.ts';

// REST capability probing and classification for GitHub native stacked PRs (ADR-078, issue #1626).
// Fail-closed to manual stacking whenever the API is unavailable, unverified, or non-GitHub.

export type StackApiStatus = 'available' | 'unavailable' | 'unknown';

export type StackApiProbeResult = {
  status: StackApiStatus;
  reason: string | null;
};

export type StackApiProbeFn = (
  endpoint: string,
  options?: { timeoutMs?: number },
) => Pick<GhSpawnResult, 'status' | 'stdout' | 'stderr' | 'error'>;

export type ProbeStackApiOptions = {
  repo?: string | null;
  forge?: string | null;
  forgeChannel?: 'gh' | 'rest' | 'mcp' | null;
  probe?: StackApiProbeFn;
  timeoutMs?: number;
};

const VALID_REPO_SLUG = /^[A-Za-z0-9_.][A-Za-z0-9_.-]*\/[A-Za-z0-9_.][A-Za-z0-9_.-]*$/;
export const DEFAULT_PROBE_TIMEOUT_MS = 5000;
const PROBE_RETRIES = 2;

/** A server error or timeout may clear on its own; every other failure is final for this probe. */
export const isTransient = (result: Pick<GhSpawnResult, 'stderr' | 'error'>): boolean =>
  result.error?.code === 'ETIMEDOUT' || /\bHTTP\s*5\d\d\b/.test(result.stderr ?? '');

/** Runs `run` once, then up to `PROBE_RETRIES` more times while it fails with a `retryable` error. */
export const retryCall = <R extends Pick<GhSpawnResult, 'status' | 'stderr' | 'error'>>(
  run: () => R,
  retryable: (result: R) => boolean,
): { result: R; attempts: number } => {
  let result = run();
  let attempts = 1;
  while (attempts <= PROBE_RETRIES && result.status !== 0 && retryable(result)) {
    result = run();
    attempts++;
  }
  return { result, attempts };
};

export const isValidRepoSlug = (repo: string): boolean => {
  if (!VALID_REPO_SLUG.test(repo)) return false;
  const [owner, name] = repo.split('/');
  return owner !== '.' && owner !== '..' && name !== '.' && name !== '..';
};

const classifyHttpStderr = (stderr: string, stdout: string): StackApiProbeResult => {
  if (isUnavailable(stderr)) {
    return { status: 'unavailable', reason: 'REST stacks endpoint unavailable on this repository (HTTP 404/410)' };
  }
  if (/\bHTTP\s*403\b/.test(stderr)) {
    return { status: 'unknown', reason: 'REST stacks probe forbidden (HTTP 403): rate limit or token scope, not proof the feature is absent' };
  }
  if (/HTTP 401/.test(stderr)) {
    return { status: 'unknown', reason: 'REST stacks probe unauthorized (HTTP 401)' };
  }
  const detail = (stderr.trim() || stdout.trim() || 'stack API probe failed').split('\n')[0];
  return { status: 'unknown', reason: detail };
};

/**
 * Classifies one `GET repos/<owner>/<repo>/stacks?per_page=1` probe response.
 * Any failure mode other than HTTP 200 fails closed via `unavailable` or `unknown`.
 */
export function classifyStackApiResponse(
  result: Pick<GhSpawnResult, 'status' | 'stdout' | 'stderr' | 'error'>,
): StackApiProbeResult {
  if (result.status === 0) return { status: 'available', reason: null };
  if (result.error?.code === 'ENOENT') return { status: 'unknown', reason: 'gh CLI not found' };
  if (result.error?.code === 'ETIMEDOUT') return { status: 'unknown', reason: 'stack API probe timed out' };
  return classifyHttpStderr(result.stderr ?? '', result.stdout ?? '');
}

/**
 * Probes whether GitHub's REST stacked-PR API is available on `repo`.
 * Never invokes the CLI for non-GitHub forges, invalid/missing repo slugs, or when no
 * GitHub REST channel is available.
 */
export function probeStackApi(opts: ProbeStackApiOptions): StackApiProbeResult {
  if (opts.forge && opts.forge !== 'github') {
    return { status: 'unavailable', reason: `native stack API is GitHub-only (forge=${opts.forge})` };
  }
  if (!opts.repo || !isValidRepoSlug(opts.repo)) {
    return { status: 'unknown', reason: opts.repo ? 'invalid repository slug' : 'no repository configured' };
  }
  if (opts.forgeChannel !== 'gh' && opts.forgeChannel !== 'rest') {
    return { status: 'unknown', reason: 'no GitHub REST channel available' };
  }

  const probeFn: StackApiProbeFn =
    opts.probe ?? ((endpoint, options) => runGhApi('GET', endpoint, undefined, options));
  const probeOptions = { timeoutMs: opts.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS };
  const { result } = retryCall(() => probeFn(`repos/${opts.repo}/stacks?per_page=1`, probeOptions), isTransient);
  return classifyStackApiResponse(result);
}

/** Returns true only when `stackApi` explicitly verified `available`; fails closed otherwise. */
export const useNativeStack = (stackApi: StackApiProbeResult | null | undefined): boolean =>
  stackApi?.status === 'available';

/** The `stack_api` status the last `run-context.ts` wrote under `campaignDir`; absent, unreadable or malformed is `unknown`. */
export const readRecordedStackApi = (campaignDir: string): StackApiStatus => {
  try {
    const record = readJsonFile(path.join(campaignDir, 'run-context.json'), 'run-context.json') as { stack_api?: { status?: unknown } };
    const status = record.stack_api?.status;
    return status === 'available' || status === 'unavailable' ? status : 'unknown';
  } catch {
    return 'unknown';
  }
};
