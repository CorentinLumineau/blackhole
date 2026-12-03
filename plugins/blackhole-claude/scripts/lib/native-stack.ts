import path from 'node:path';
import { readJsonFile } from './fs.ts';
import { runGhApi, type GhSpawnResult } from './forge-adapter/cli.ts';
import { isUnavailable } from './forge-adapter/dependencies.ts';
import type { OpenPrSnapshot } from './open-pr-snapshot.ts';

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

/** Runs `run` once, then up to `PROBE_RETRIES` more times while it fails with a `retryable` error. */
const retryCall = <R extends Pick<GhSpawnResult, 'status' | 'stderr' | 'error'>>(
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
  const probeOptions = { timeoutMs: opts.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS };
  const { result } = retryCall(() => probeFn(`repos/${opts.repo}/stacks?per_page=1`, probeOptions), isTransient);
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

// ---- Creating or extending a native stack for the child of a stacked PR (ADR-078) ----

export type NativeStackParent = {
  pr: number;
  /** Slug of the repository the head branch lives in; null when it is a fork or unknown. */
  headRepo: string | null;
  baseRef: string;
  headRef: string;
  /** `base` is the base branch of the stack's bottom PR. */
  nativeStack: { number: number; position: number; size: number; base: string } | null;
  /** Open PRs, the child included, whose base ref is this parent's head ref. */
  openChildren: number[];
};

export type NativeStackDecision =
  | { action: 'create'; reason: string }
  | { action: 'extend'; stack: number; reason: string }
  | { action: 'manual'; reason: string };

export type NativeStackInput = {
  stackApi: StackApiProbeResult | null | undefined;
  repo: string;
  targetBranch: string;
  child: { pr: number; headRepo: string | null };
  parent: NativeStackParent | null;
};

const manual = (reason: string): NativeStackDecision => ({ action: 'manual', reason });

/**
 * Whether the child of a stacked PR joins a native stack. Anything but a verified linear chain of
 * same-repo PRs on the target branch is `manual`, which leaves the base-branch stack as it is.
 */
export function decideNativeStack(i: NativeStackInput): NativeStackDecision {
  if (!useNativeStack(i.stackApi)) return manual(`stack API is not available (${i.stackApi?.status ?? 'not recorded'})`);
  const { parent, child } = i;
  if (parent === null) return manual('no parent PR to stack on');
  if (parent.headRepo !== i.repo || child.headRepo !== i.repo) return manual('parent and child heads are not both in the same repository');
  if (parent.openChildren.length !== 1 || parent.openChildren[0] !== child.pr) {
    return manual(`parent #${parent.pr} has open children ${JSON.stringify(parent.openChildren)}, not exactly the child: not a linear chain`);
  }
  const stack = parent.nativeStack;
  if (stack === null) {
    return parent.baseRef === i.targetBranch
      ? { action: 'create', reason: `linear chain: #${parent.pr} on ${i.targetBranch}, then #${child.pr}` }
      : manual(`parent #${parent.pr} is not based on the target branch ${i.targetBranch}`);
  }
  if (stack.position < 1 || stack.position !== stack.size) return manual(`parent #${parent.pr} is not the top of native stack #${stack.number}`);
  if (stack.base !== i.targetBranch) return manual(`native stack #${stack.number} is not based on the target branch ${i.targetBranch}`);
  return { action: 'extend', stack: stack.number, reason: `parent #${parent.pr} is the top of native stack #${stack.number}` };
}

/**
 * The parent PR as `decideNativeStack` reads it, from a readable snapshot; null when it is not open.
 * A native-stack ref the snapshot marks unsupported, or whose bottom PR is not open, reports
 * position 0 and size 0, so `extend` is refused for it.
 */
export const parentFromSnapshot = (snapshot: OpenPrSnapshot & { status: 'ok' }, repo: string, parentPr: number): NativeStackParent | null => {
  const parent = snapshot.prs.find((p) => p.number === parentPr);
  if (!parent) return null;
  const ref = parent.nativeStack;
  const bottom = ref ? snapshot.prs.find((p) => p.number === ref.bottom) : undefined;
  const usable = ref && !ref.unsupported && bottom;
  return {
    pr: parent.number,
    headRepo: parent.isFork ? null : repo,
    baseRef: parent.baseRefName,
    headRef: parent.headRefName,
    nativeStack: ref ? { number: ref.number, position: usable ? ref.position : 0, size: usable ? ref.size : 0, base: bottom?.baseRefName ?? '' } : null,
    openChildren: snapshot.prs.filter((p) => p.baseRefName === parent.headRefName).map((p) => p.number),
  };
};

export type StackCall = (
  method: 'POST',
  endpoint: string,
  body: unknown,
) => Pick<GhSpawnResult, 'status' | 'stdout' | 'stderr' | 'error'>;

export type ApplyResult = { action: 'created' | 'extended' | 'manual'; reason: string; attempts: number };

export type ApplyNativeStackOptions = { repo: string; parentPr: number; childPr: number; call?: StackCall };

/** A stack another request is modifying answers 409; it is retried like a transient failure. */
const isStackRetryable = (result: Pick<GhSpawnResult, 'stderr' | 'error'>): boolean =>
  isTransient(result) || /\bHTTP\s*409\b/.test(result.stderr ?? '');

/**
 * Performs the `create` or `extend` call. Every failure, 422 and 403 included, is a `manual`
 * result and never a throw: the child already has its base-branch stack to fall back on.
 */
export function applyNativeStack(decision: NativeStackDecision, opts: ApplyNativeStackOptions): ApplyResult {
  if (decision.action === 'manual') return { action: 'manual', reason: decision.reason, attempts: 0 };
  if (!isValidRepoSlug(opts.repo)) return { action: 'manual', reason: 'invalid repository slug', attempts: 0 };
  const call: StackCall = opts.call ?? ((method, endpoint, body) => runGhApi(method, endpoint, body, { timeoutMs: DEFAULT_PROBE_TIMEOUT_MS }));
  const [endpoint, body] =
    decision.action === 'create'
      ? [`repos/${opts.repo}/stacks`, { pull_requests: [opts.parentPr, opts.childPr] }]
      : [`repos/${opts.repo}/stacks/${decision.stack}/add`, { pull_requests: [opts.childPr] }];
  const { result, attempts } = retryCall(() => call('POST', endpoint, body), isStackRetryable);
  if (result.status === 0) return { action: decision.action === 'create' ? 'created' : 'extended', reason: decision.reason, attempts };
  const detail = (result.stderr.trim() || 'native stack call failed').split('\n')[0];
  return { action: 'manual', reason: `native stack call failed after ${attempts} attempt(s): ${detail}`, attempts };
}
