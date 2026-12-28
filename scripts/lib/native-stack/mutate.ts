import { errorLine } from '../error-line.ts';
import { runGhApi, type GhSpawnResult } from '../forge-adapter/cli.ts';
import { isUnavailable } from '../forge-adapter/dependencies.ts';
import { listNativeStacks } from '../forge-adapter/github.ts';
import type { NativeStackRef } from '../native-member-guard.ts';
import type { OpenPrSnapshot } from '../open-pr-snapshot.ts';
import {
  DEFAULT_PROBE_TIMEOUT_MS,
  isTransient,
  isValidRepoSlug,
  retryCall,
  useNativeStack,
  type StackApiProbeResult,
} from './probe.ts';

// Creating, extending, and dissolving GitHub native stacks (ADR-078).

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

const decideStackAction = (parent: NativeStackParent, childPr: number, targetBranch: string): NativeStackDecision => {
  const stack = parent.nativeStack;
  if (stack === null) {
    return parent.baseRef === targetBranch
      ? { action: 'create', reason: `linear chain: #${parent.pr} on ${targetBranch}, then #${childPr}` }
      : manual(`parent #${parent.pr} is not based on the target branch ${targetBranch}`);
  }
  if (stack.position < 1 || stack.position !== stack.size) {
    return manual(`parent #${parent.pr} is not the top of native stack #${stack.number}`);
  }
  if (stack.base !== targetBranch) {
    return manual(`native stack #${stack.number} is not based on the target branch ${targetBranch}`);
  }
  return { action: 'extend', stack: stack.number, reason: `parent #${parent.pr} is the top of native stack #${stack.number}` };
};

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
  return decideStackAction(parent, child.pr, i.targetBranch);
}

const projectNativeStackRef = (
  snapshot: OpenPrSnapshot & { status: 'ok' },
  ref: NativeStackRef,
): NonNullable<NativeStackParent['nativeStack']> => {
  const bottom = snapshot.prs.find((p) => p.number === ref.bottom);
  const usable = !ref.unsupported && bottom;
  return {
    number: ref.number,
    position: usable ? ref.position : 0,
    size: usable ? ref.size : 0,
    base: bottom?.baseRefName ?? '',
  };
};

/**
 * The parent PR as `decideNativeStack` reads it, from a readable snapshot; null when it is not open.
 * A native-stack ref the snapshot marks unsupported, or whose bottom PR is not open, reports
 * position 0 and size 0, so `extend` is refused for it.
 */
export const parentFromSnapshot = (snapshot: OpenPrSnapshot & { status: 'ok' }, repo: string, parentPr: number): NativeStackParent | null => {
  const parent = snapshot.prs.find((p) => p.number === parentPr);
  if (!parent) return null;
  return {
    pr: parent.number,
    headRepo: parent.isFork ? null : repo,
    baseRef: parent.baseRefName,
    headRef: parent.headRefName,
    nativeStack: parent.nativeStack ? projectNativeStackRef(snapshot, parent.nativeStack) : null,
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

const verifyDissolved = (stillMember: () => boolean, stack: number, topPr: number, attempts: number): DissolveResult => {
  let member: boolean;
  try {
    member = stillMember();
  } catch (error) {
    return { dissolved: false, reason: `native stack #${stack}: membership of PR #${topPr} could not be re-read after the DELETE: ${errorLine(error)}`, attempts };
  }
  if (member) {
    return { dissolved: false, reason: `PR #${topPr} is still a member of native stack #${stack} after the DELETE`, attempts };
  }
  return { dissolved: true, reason: `dissolved native stack #${stack} for fold delivery of PR #${topPr}`, attempts };
};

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
  return verifyDissolved(stillMember, opts.stack, opts.topPr, attempts);
}
