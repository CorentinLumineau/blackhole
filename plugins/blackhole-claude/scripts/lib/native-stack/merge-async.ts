import { runGhApi, type GhSpawnResult } from '../forge-adapter/cli.ts';
import { guardNativeMember, type NativeStackRef } from '../native-member-guard.ts';
import { dissolveNativeStack, type DissolveStackCall } from './mutate.ts';
import { DEFAULT_PROBE_TIMEOUT_MS, isValidRepoSlug } from './probe.ts';

// Bottom-only merge-async for native stack members (ADR-078 slice 4, issue #1773).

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

export type EnqueueMergeAsyncResult =
  | { done: true; result: MergeStacksResult }
  | { done: false; uuid: string };

/** Dissolves the native stack for a fold-transition top PR and advises sync merge transport if dissolved. */
export function handleFoldTransition(
  opts: Pick<MergeStacksOptions, 'repo' | 'pr' | 'dissolveCall' | 'stillMember'> & { nativeStack: NativeStackRef },
  routeReason: string,
): MergeStacksResult {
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
  return { transport: 'sync', status: 'advised', reason: `${routeReason}; ${dissolved.reason}`, attempts: 0 };
}

/** Sends the initial `PUT .../merge-async` enqueue call and returns either a terminal result or the job UUID to poll. */
export function enqueueMergeAsync(
  call: MergeAsyncCall,
  mergePath: string,
  opts: Pick<MergeStacksOptions, 'sha' | 'mergeMethod'>,
): EnqueueMergeAsyncResult {
  const enqueue = call('PUT', mergePath, { sha: opts.sha, merge_method: opts.mergeMethod });
  if (enqueue.status !== 0) {
    const detail = (enqueue.stderr.trim() || 'merge-async enqueue failed').split('\n')[0];
    return { done: true, result: { transport: 'async', status: 'failed', reason: detail, uuid: '', attempts: 1 } };
  }

  const first = parseMergeAsyncPoll(enqueue.stdout);
  if (first.status === 'merged') {
    return {
      done: true,
      result: {
        transport: 'async',
        status: 'merged',
        reason: first.details?.message ?? 'Pull request was merged.',
        uuid: first.details?.uuid ?? '',
        attempts: 1,
      },
    };
  }

  const uuid = first.details?.uuid;
  if (!uuid) {
    return { done: true, result: { transport: 'async', status: 'failed', reason: 'merge-async response missing uuid', uuid: '', attempts: 1 } };
  }

  return { done: false, uuid };
}

const classifyPollRow = (row: MergeAsyncPollRow, uuid: string, attempt: number): MergeStacksResult | null => {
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
  return null;
};

/** Polls `GET .../merge-async/<uuid>` up to `pollAttempts` until merged, failed, non-pending, or budget exhaustion. */
export function pollMergeAsync(
  call: MergeAsyncCall,
  mergePath: string,
  uuid: string,
  opts: Pick<MergeStacksOptions, 'pollAttempts' | 'pollIntervalMs' | 'sleep'> = {},
): MergeStacksResult {
  const max = opts.pollAttempts ?? 12;
  const interval = opts.pollIntervalMs ?? 5_000;
  const sleep = opts.sleep ?? Bun.sleepSync;

  for (let attempt = 1; attempt <= max; attempt++) {
    if (attempt > 1) sleep(interval);
    const poll = call('GET', `${mergePath}/${uuid}`);
    if (poll.status !== 0) {
      const detail = (poll.stderr.trim() || 'merge-async poll failed').split('\n')[0];
      return { transport: 'async', status: 'pending', reason: detail, uuid, attempts: attempt };
    }
    const verdict = classifyPollRow(parseMergeAsyncPoll(poll.stdout), uuid, attempt);
    if (verdict) return verdict;
  }
  return {
    transport: 'async',
    status: 'pending',
    reason: `merge-async poll budget exhausted after ${max} attempt(s)`,
    uuid,
    attempts: max,
  };
}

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
    return handleFoldTransition({ ...opts, nativeStack: opts.nativeStack }, route.reason);
  }
  if (route.transport === 'sync') return { transport: 'sync', status: 'advised', reason: route.reason, attempts: 0 };
  if (!isValidRepoSlug(opts.repo)) return { transport: 'refused', status: 'refused', reason: 'invalid repository slug', attempts: 0 };

  const call: MergeAsyncCall =
    opts.call ?? ((method, endpoint, body) => runGhApi(method, endpoint, body, { timeoutMs: DEFAULT_PROBE_TIMEOUT_MS }));
  const mergePath = `repos/${opts.repo}/pulls/${opts.pr}/merge-async`;
  const enqueued = enqueueMergeAsync(call, mergePath, opts);
  if (enqueued.done) return enqueued.result;
  return pollMergeAsync(call, mergePath, enqueued.uuid, opts);
}
