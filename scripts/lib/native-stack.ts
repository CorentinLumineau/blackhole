import path from 'node:path';
import { readJsonFile } from './fs.ts';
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

// ---- Guards on a PR that belongs to an open native stack (ADR-078, ADR-051 D4 for Blackhole's own actions) ----

/** `position` 1 is the bottom of the stack, `size` the top; derived from the base/head chain, never from API order. */
export type NativeStackRef = { number: number; position: number; size: number; bottom?: number; unsupported?: boolean };

export type NativeAction = 'retarget' | 'merge' | 'parent';

export type GuardVerdict = { allowed: boolean; reason?: string };

/**
 * Whether Blackhole may act on a PR that is a member of a native stack. A PR outside any stack
 * (`nativeStack` null or absent) is always allowed: that is the behaviour before native stacks.
 * `retarget` is refused for every member (the stack owns its bases, whatever the position, so the
 * position is not read); `merge` only at the bottom; `parent` (another PR stacking on this one)
 * only at the top.
 */
export const guardNativeMember = (action: NativeAction, pr: { number: number; nativeStack?: NativeStackRef | null }): GuardVerdict => {
  const stack = pr.nativeStack;
  if (!stack) return { allowed: true };
  if (stack.unsupported) return { allowed: false, reason: `PR #${pr.number} is a member of native stack #${stack.number} whose shape is not a linear chain of open same-repo PRs; left to manual handling` };
  switch (action) {
    case 'retarget':
      return { allowed: false, reason: `PR #${pr.number} is a member of native stack #${stack.number}; its base belongs to the stack and is never retargeted` };
    case 'merge':
      return stack.position === 1
        ? { allowed: true }
        : { allowed: false, reason: `PR #${pr.number} is position ${stack.position} of ${stack.size} in native stack #${stack.number}; merge the bottom PR${stack.bottom == null ? '' : ` #${stack.bottom}`} first` };
    case 'parent':
      return stack.position === stack.size
        ? { allowed: true }
        : { allowed: false, reason: `PR #${pr.number} is position ${stack.position} of ${stack.size} in native stack #${stack.number}; only the top PR can be a stack parent` };
  }
};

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
