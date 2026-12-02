import { runGhApi, type GhSpawnResult } from './forge-adapter/cli.ts';
import { isUnavailable } from './forge-adapter/dependencies.ts';

// Single seam for GitHub native stacked PRs (ADR-078, issue #1626).
// Slice 1 owns read-only per-repo feature detection; fail-closed to manual stacking whenever
// the API is unavailable, unverified, or configured for a non-GitHub forge.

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
const DEFAULT_PROBE_TIMEOUT_MS = 5000;
const PROBE_RETRIES = 2;

/** A server error or timeout may clear on its own; every other failure is final for this probe. */
const isTransient = (result: Pick<GhSpawnResult, 'stderr' | 'error'>): boolean =>
  result.error?.code === 'ETIMEDOUT' || /\bHTTP\s*5\d\d\b/.test(result.stderr ?? '');

const isValidRepoSlug = (repo: string): boolean => {
  if (!VALID_REPO_SLUG.test(repo)) return false;
  const [owner, name] = repo.split('/');
  return owner !== '.' && owner !== '..' && name !== '.' && name !== '..';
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

  const stderr = result.stderr ?? '';
  if (isUnavailable(stderr)) {
    return { status: 'unavailable', reason: 'REST stacks endpoint unavailable on this repository (HTTP 404/410)' };
  }
  if (/\bHTTP\s*403\b/.test(stderr)) {
    return { status: 'unknown', reason: 'REST stacks probe forbidden (HTTP 403): rate limit or token scope, not proof the feature is absent' };
  }
  if (/HTTP 401/.test(stderr)) {
    return { status: 'unknown', reason: 'REST stacks probe unauthorized (HTTP 401)' };
  }
  const detail = (stderr.trim() || (result.stdout ?? '').trim() || 'stack API probe failed').split('\n')[0];
  return { status: 'unknown', reason: detail };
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
  let result = probeFn(`repos/${opts.repo}/stacks?per_page=1`, {
    timeoutMs: opts.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS,
  });
  for (let retry = 0; retry < PROBE_RETRIES && result.status !== 0 && isTransient(result); retry++) {
    result = probeFn(`repos/${opts.repo}/stacks?per_page=1`, {
      timeoutMs: opts.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS,
    });
  }
  return classifyStackApiResponse(result);
}

/** Returns true only when `stackApi` explicitly verified `available`; fails closed otherwise. */
export const useNativeStack = (stackApi: StackApiProbeResult | null | undefined): boolean =>
  stackApi?.status === 'available';
