import path from 'node:path';
import { errorLine } from './error-line.ts';
import { readJsonFile } from './fs.ts';
import { runGhApi, type GhSpawnResult } from './forge-adapter/cli.ts';
import { isUnavailable } from './forge-adapter/dependencies.ts';
import { listNativeStacks } from './forge-adapter/github.ts';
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

export type NativeAction = 'retarget' | 'merge' | 'parent' | 'fold';

export type GuardVerdict = { allowed: boolean; reason?: string };

/**
 * Whether Blackhole may act on a PR that is a member of a native stack. A PR outside any stack
 * (`nativeStack` null or absent) is always allowed: that is the behaviour before native stacks.
 * `retarget` is refused for every member (the stack owns its bases, whatever the position, so the
 * position is not read); `merge` only at the bottom; `parent` (another PR stacking on this one)
 * only at the top; `fold` (dissolving native stack membership for fold delivery) only at the top.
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
    case 'fold':
      return stack.position === stack.size
        ? { allowed: true }
        : { allowed: false, reason: `PR #${pr.number} is position ${stack.position} of ${stack.size} in native stack #${stack.number}; only the top PR can fold the stack` };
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

export type DissolveStackCall = (
  method: 'DELETE',
  endpoint: string,
) => Pick<GhSpawnResult, 'status' | 'stdout' | 'stderr' | 'error'>;

export type DissolveNativeStackOptions = {
  repo: string;
  stack: number;
  topPr: number;
  call?: DissolveStackCall;
  /** Re-reads native stack membership of `topPr`; defaults to the forge's open stack list. A throw is read as still a member. */
  stillMember?: () => boolean;
};

export type DissolveResult = {
  dissolved: boolean;
  reason: string;
  attempts: number;
};

const defaultStillMember = (repo: string, pr: number): boolean =>
  listNativeStacks(repo).some((s) => s.members.some((m) => m.number === pr));

/**
 * Dissolves an open native stack before fold-delivery retargeting of `topPr` to the target branch.
 * `DELETE repos/<repo>/stacks/<n>` has no observed contract (ADR-078 amendment, 2026-12-11), so
 * the DELETE's own answer is never trusted: `dissolved` is reported only when a membership
 * re-probe shows `topPr` left every open stack. A 404/410 on an absent endpoint, any other
 * failure, or an unreadable re-probe is `dissolved: false`.
 */
export function dissolveNativeStack(opts: DissolveNativeStackOptions): DissolveResult {
  if (!isValidRepoSlug(opts.repo)) return { dissolved: false, reason: 'invalid repository slug', attempts: 0 };
  const call: DissolveStackCall =
    opts.call ?? ((method, endpoint) => runGhApi(method, endpoint, undefined, { timeoutMs: DEFAULT_PROBE_TIMEOUT_MS }));
  const stillMember = opts.stillMember ?? (() => defaultStillMember(opts.repo, opts.topPr));
  const endpoint = `repos/${opts.repo}/stacks/${opts.stack}`;
  const { result, attempts } = retryCall(() => call('DELETE', endpoint), isStackRetryable);
  const answered = result.status === 0 || isUnavailable(result.stderr ?? '');
  if (!answered) {
    const detail = (result.stderr.trim() || 'native stack dissolve failed').split('\n')[0];
    return { dissolved: false, reason: `could not dissolve native stack #${opts.stack} after ${attempts} attempt(s): ${detail}`, attempts };
  }
  let member: boolean;
  try {
    member = stillMember();
  } catch (error) {
    return { dissolved: false, reason: `native stack #${opts.stack}: membership of PR #${opts.topPr} could not be re-read after the DELETE: ${errorLine(error)}`, attempts };
  }
  if (member) {
    return { dissolved: false, reason: `PR #${opts.topPr} is still a member of native stack #${opts.stack} after the DELETE`, attempts };
  }
  return { dissolved: true, reason: `dissolved native stack #${opts.stack} for fold delivery of PR #${opts.topPr}`, attempts };
}

// ---- Bottom-only merge-async for native stack members (ADR-078 slice 4, issue #1773) ----

export type MergeStackMethod = 'squash' | 'merge' | 'rebase';

export type MergeStacksVerdict =
  | { transport: 'sync'; reason: string }
  | { transport: 'async'; reason: string }
  | { transport: 'refused'; reason: string };

/**
 * Whether the merge gate should use the sync `PUT /pulls/N/merge` transport or `merge-async`.
 * A PR outside any native stack keeps today's sync path; a mid-stack member is refused outright.
 * Under an explicit fold transition (`opts.fold === true`), only the top PR is allowed and routes
 * through sync merge transport once native stack membership is dissolved.
 */
export const decideMergeStacksTransport = (
  pr: { number: number; nativeStack?: NativeStackRef | null },
  opts?: { fold?: boolean },
): MergeStacksVerdict => {
  const stack = pr.nativeStack;
  if (!stack) return { transport: 'sync', reason: `PR #${pr.number} is not in an open native stack` };
  if (opts?.fold) {
    const verdict = guardNativeMember('fold', pr);
    if (!verdict.allowed) return { transport: 'refused', reason: verdict.reason ?? `fold transition of PR #${pr.number} refused` };
    return { transport: 'sync', reason: `PR #${pr.number} is the top of native stack #${stack.number} transitioning via fold delivery` };
  }
  const verdict = guardNativeMember('merge', pr);
  if (!verdict.allowed) return { transport: 'refused', reason: verdict.reason ?? `merge of PR #${pr.number} refused` };
  return { transport: 'async', reason: `PR #${pr.number} is the bottom of native stack #${stack.number}` };
};

export type MergeAsyncPollRow = { status?: string; details?: { message?: string; uuid?: string } };

export const parseMergeAsyncPoll = (stdout: string): MergeAsyncPollRow => {
  try {
    return JSON.parse(stdout || '{}') as MergeAsyncPollRow;
  } catch {
    return {};
  }
};

export type MergeAsyncCall = (
  method: 'PUT' | 'GET',
  endpoint: string,
  body?: unknown,
) => Pick<GhSpawnResult, 'status' | 'stdout' | 'stderr' | 'error'>;

export type MergeStacksResult =
  | { transport: 'sync'; status: 'advised'; reason: string; attempts: 0 }
  | { transport: 'refused'; status: 'refused'; reason: string; attempts: 0 }
  | { transport: 'async'; status: 'merged' | 'failed' | 'pending'; reason: string; uuid: string; attempts: number };

const PENDING_ASYNC = new Set(['pending', 'enqueued']);

export type MergeStacksOptions = {
  repo: string;
  pr: number;
  sha: string;
  mergeMethod: MergeStackMethod;
  nativeStack?: NativeStackRef | null;
  fold?: boolean;
  dissolveCall?: DissolveStackCall;
  stillMember?: () => boolean;
  call?: MergeAsyncCall;
  pollAttempts?: number;
  pollIntervalMs?: number;
  sleep?: (ms: number) => void;
};

/**
 * Chooses merge transport and, for a native-stack bottom PR, enqueues `merge-async` and polls to a
 * terminal or budget-exhausted verdict. `pending` is never `merged` — the orchestrator re-polls next turn.
 * Under an explicit fold transition (`opts.fold === true`), dissolves the native stack for the top PR
 * and returns `sync`/`advised` so the caller can retarget to `target_branch` and merge via sync transport.
 * A non-member returns `sync`/`advised` so the caller keeps `PUT /pulls/N/merge` or `gh pr merge`.
 */
export function merge_stacks(opts: MergeStacksOptions): MergeStacksResult {
  const route = decideMergeStacksTransport({ number: opts.pr, nativeStack: opts.nativeStack }, { fold: opts.fold });
  if (route.transport === 'refused') return { transport: 'refused', status: 'refused', reason: route.reason, attempts: 0 };
  if (opts.fold && opts.nativeStack) {
    const dissolved = dissolveNativeStack({
      repo: opts.repo,
      stack: opts.nativeStack.number,
      topPr: opts.pr,
      call: opts.dissolveCall,
      stillMember: opts.stillMember,
    });
    if (!dissolved.dissolved) {
      return { transport: 'refused', status: 'refused', reason: dissolved.reason, attempts: 0 };
    }
    return { transport: 'sync', status: 'advised', reason: `${route.reason}; ${dissolved.reason}`, attempts: 0 };
  }
  if (route.transport === 'sync') return { transport: 'sync', status: 'advised', reason: route.reason, attempts: 0 };
  if (!isValidRepoSlug(opts.repo)) return { transport: 'refused', status: 'refused', reason: 'invalid repository slug', attempts: 0 };

  const call: MergeAsyncCall =
    opts.call ?? ((method, endpoint, body) => runGhApi(method, endpoint, body, { timeoutMs: DEFAULT_PROBE_TIMEOUT_MS }));
  const mergePath = `repos/${opts.repo}/pulls/${opts.pr}/merge-async`;
  const enqueue = call('PUT', mergePath, { sha: opts.sha, merge_method: opts.mergeMethod });
  if (enqueue.status !== 0) {
    const detail = (enqueue.stderr.trim() || 'merge-async enqueue failed').split('\n')[0];
    return { transport: 'async', status: 'failed', reason: detail, uuid: '', attempts: 1 };
  }

  const first = parseMergeAsyncPoll(enqueue.stdout);
  if (first.status === 'merged') {
    return {
      transport: 'async',
      status: 'merged',
      reason: first.details?.message ?? 'Pull request was merged.',
      uuid: first.details?.uuid ?? '',
      attempts: 1,
    };
  }

  const uuid = first.details?.uuid;
  if (!uuid) {
    return { transport: 'async', status: 'failed', reason: 'merge-async response missing uuid', uuid: '', attempts: 1 };
  }

  const max = opts.pollAttempts ?? 12;
  const interval = opts.pollIntervalMs ?? 5_000;
  const sleep = opts.sleep ?? (() => {});

  for (let attempt = 1; attempt <= max; attempt++) {
    if (attempt > 1) sleep(interval);
    const poll = call('GET', `${mergePath}/${uuid}`);
    if (poll.status !== 0) {
      const detail = (poll.stderr.trim() || 'merge-async poll failed').split('\n')[0];
      return { transport: 'async', status: 'pending', reason: detail, uuid, attempts: attempt };
    }
    const row = parseMergeAsyncPoll(poll.stdout);
    const state = row.status ?? '';
    if (state === 'merged') {
      return { transport: 'async', status: 'merged', reason: row.details?.message ?? 'merged', uuid, attempts: attempt };
    }
    if (state === 'failed' || state === 'error') {
      return { transport: 'async', status: 'failed', reason: row.details?.message ?? state, uuid, attempts: attempt };
    }
    if (!PENDING_ASYNC.has(state) && state !== '') {
      return { transport: 'async', status: 'pending', reason: `merge-async status ${state}`, uuid, attempts: attempt };
    }
  }
  return {
    transport: 'async',
    status: 'pending',
    reason: `merge-async poll budget exhausted after ${max} attempt(s)`,
    uuid,
    attempts: max,
  };
}

export type StackMergeAfterRow = {
  issue: number;
  stacked_on?: number | null;
  merge_after?: number[];
  /** Intermediate issue numbers folded into this top PR/issue; treated as satisfying `merge_after`. */
  folded_issues?: number[];
};

export type MapStackMergeAfterOptions = {
  foldedIssues?: Iterable<number>;
  topPr?: number | null;
  issues?: Record<string, { folded_into?: number | null }>;
};

/**
 * `queue-dag.md` Step 3b: union declared `merge_after` with `stacked_on`. Native create/extend and
 * manual base-branch stacking share the same merge-time edge; a `manual` native verdict only means
 * transport and GitHub topology stay on the base-branch stack.
 * Intermediate issues whose queue `folded_into` (a PR number) equals the top PR's number (or listed in `folded_issues`) satisfy
 * `merge_after` for the top PR and are removed from its blocking list.
 */
export const mapStackMergeAfter = (row: StackMergeAfterRow, opts?: MapStackMergeAfterOptions): number[] => {
  const satisfied = new Set<number>(row.folded_issues ?? []);
  if (opts?.foldedIssues) {
    for (const id of opts.foldedIssues) satisfied.add(id);
  }
  if (opts?.issues) {
    for (const [idStr, entry] of Object.entries(opts.issues)) {
      const target = entry?.folded_into;
      if (target == null) continue;
      if (opts.topPr != null && target === opts.topPr) {
        const id = Number(idStr);
        if (Number.isInteger(id)) satisfied.add(id);
      }
    }
  }
  const out = [...(row.merge_after ?? [])];
  const parent = row.stacked_on;
  if (parent != null && parent !== row.issue && !out.includes(parent)) out.push(parent);
  return out.filter((id) => !satisfied.has(id)).sort((a, b) => a - b);
};

export const mergeAfterFromStackNative = (
  row: StackMergeAfterRow,
  nativeResult: 'created' | 'extended' | 'manual',
  opts?: MapStackMergeAfterOptions,
): { merge_after: number[]; native_applied: boolean } => ({
  merge_after: mapStackMergeAfter(row, opts),
  native_applied: nativeResult !== 'manual',
});

/** When the parent was in the same native stack as the child, §7 replay is skipped — GitHub restacks (ADR-078 D5). */
export const nativeChildSkipsManualRepair = (child: { nativeStack?: NativeStackRef | null }, parentMergedInSameStack: boolean): boolean =>
  parentMergedInSameStack && child.nativeStack != null && !child.nativeStack.unsupported;
