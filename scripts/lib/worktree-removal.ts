import * as fs from 'fs';
import * as path from 'path';
import { parseCampaignWorkerBranch } from './campaign-branch.ts';
import type { ForgePr } from './forge-adapter/types.ts';
import { ownLanes } from './lane.ts';
import type { GitRunner, WorktreeEntry } from './merged-branch-cleanup.ts';

/** Activity window after which an untouched worktree counts as idle. Deliberately well under one hour. */
export const WORKTREE_ACTIVITY_GRACE_MS = 30 * 60_000;

/**
 * Why a worktree is never removed. Each reason protects one thing that `git worktree remove` would
 * otherwise destroy silently: it deletes gitignored files without refusing, so campaign state and
 * nested worktrees are checked by hand; `@{u}` is unreliable on `--no-track` campaign worktrees, so
 * "nothing unpushed" is proven from refs (see `unpushedProof`); anything that cannot be proven is
 * refused, never removed. `out-of-scope`, `detached-head`, `protected-branch`, `other-lane`,
 * `not-stale`, `open-pr`, `open-list-truncated`, `closed-list-truncated` and `remove-failed` come from the stale pass's own
 * selection and action, the rest from `assessWorktreeRemoval`.
 */
export type RemovalRefusal =
  | 'main-worktree'
  | 'caller-cwd'
  | 'locked'
  | 'contains-worktree'
  | 'ignored-campaign-state'
  | 'active-claim'
  | 'peers-unreadable'
  | 'recent-activity'
  | 'status-failed'
  | 'dirty-worktree'
  | 'unpushed-commits'
  | 'unpushed-unproven';

/** Why a stale-worktree candidate was not removed: a removal refusal or a scope/signal skip. */
export type StaleReason =
  | RemovalRefusal
  | 'out-of-scope'
  | 'detached-head'
  | 'protected-branch'
  | 'other-lane'
  | 'not-stale'
  | 'open-pr'
  | 'open-list-truncated'
  | 'closed-list-truncated'
  | 'remove-failed';

/** Every open PR, and the closed ones of the branches asked for. A `*Truncated` list is incomplete: a missing PR proves nothing. */
export type PrLists = { open: ForgePr[]; closed: ForgePr[]; openTruncated: boolean; closedTruncated: boolean };

/** Reads the lists for `branches`. */
export type PrListReader = (branches: readonly string[]) => Promise<PrLists>;

export type RemovalTarget = {
  path: string;
  branch?: string | null;
  locked?: boolean;
  /** `headRefOid` of every merged PR for this branch: HEAD equal to one proves the commits were pushed and merged. */
  mergedHeads?: readonly string[];
};

export type RemovalContext = {
  git: GitRunner;
  realpath: (p: string) => string;
  /** Realpath of the main worktree. */
  realMain: string;
  /** Realpath of the process cwd. */
  realCwd: string;
  /** Every registered worktree path, for the nested-worktree check. */
  registered: readonly string[];
  remote: string;
  targetBranch: string;
  peerClaims: Readonly<Record<string, string>>;
  peersUnreadable: boolean;
  /** Issue numbers this campaign itself claims. Omit to skip the own-claim check. */
  ownClaims?: ReadonlySet<number>;
  /** Set to enable the activity grace. Omit to skip it. */
  graceMs?: number;
  nowMs?: number;
  mtimeMs?: (p: string) => number | null;
};

/** Outcome of a removal safety check: safe to remove, or the refusal reason. */
export type RemovalVerdict = { ok: true } | { ok: false; reason: RemovalRefusal };

/** True when `candidateDir` equals or lies under `rootDir` (both already resolved). */
export const isPathInside = (candidateDir: string, rootDir: string): boolean => {
  const rel = path.relative(rootDir, candidateDir);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

const refuse = (reason: RemovalRefusal): RemovalVerdict => ({ ok: false, reason });

const IGNORED_STATE_PATHS = ['.blackhole/queue.json', '.blackhole/findings-ledger.json', '.blackhole/plans', '.blackhole/staged'];
const NO_LOCKS = '--no-optional-locks';
/** Names the untracked mode, because `status.showUntrackedFiles=no` would hide files that a removal deletes. */
const STATUS = [NO_LOCKS, 'status', '--porcelain', '--untracked-files=normal'];
const ACTIVITY_FILES = ['HEAD', 'index', 'logs/HEAD'];

const fileMtimeMs = (p: string): number | null => {
  try {
    return fs.statSync(p).mtimeMs;
  } catch {
    return null;
  }
};

/** The issues a worktree is for, by its `wt-<n>` directory (or the conflict worker's `wt-<n>-conflict-<oid>`) and its worker branch. */
export const issuesOf = (wt: RemovalTarget): string[] => {
  const out: string[] = [];
  const dirMatch = /^wt-(\d+)(?:-conflict-[0-9a-f]+)?$/.exec(path.basename(wt.path));
  if (dirMatch) out.push(dirMatch[1]);
  const parsed = wt.branch ? parseCampaignWorkerBranch(wt.branch) : null;
  if (parsed) out.push(String(parsed.issue));
  return out;
};

const recentActivity = (wt: RemovalTarget, ctx: RemovalContext, graceMs: number): RemovalVerdict | null => {
  const gitDir = ctx.git(wt.path, ['rev-parse', '--absolute-git-dir']);
  if (!gitDir.ok || !gitDir.stdout.trim()) return refuse('status-failed');
  const stat = ctx.mtimeMs ?? fileMtimeMs;
  const times = ACTIVITY_FILES.map((f) => stat(path.join(gitDir.stdout.trim(), f))).filter((t): t is number => t !== null);
  if (times.length === 0) return refuse('status-failed');
  const age = (ctx.nowMs ?? Date.now()) - Math.max(...times);
  return age < graceMs ? refuse('recent-activity') : null;
};

/** True only when git answers exit 0; "no", an unknown object and any error all read as false. */
const isAncestor = (git: GitRunner, cwd: string, ancestor: string, descendant: string): boolean =>
  git(cwd, ['merge-base', '--is-ancestor', ancestor, descendant]).ok;

type Proof = 'proven' | 'unpushed' | 'unproven';

/**
 * "Nothing unpushed" from refs alone, cheapest first. P2: HEAD is a merged PR head. P2b: HEAD is an
 * ancestor of a merged PR head, so every commit it holds was pushed and merged even when the PR head
 * moved on and the squash no longer merges cleanly. A commit beyond the PR head is not an ancestor and
 * falls through. P1: no commit
 * reachable from HEAD is missing from the remote's refs. P3: merging HEAD into the remote target
 * changes nothing (squash merges). A proof that errors is `unproven`; all proofs answering "no" is
 * `unpushed`.
 */
const unpushedProof = (wt: RemovalTarget, ctx: RemovalContext): Proof => {
  const headRes = ctx.git(wt.path, ['rev-parse', 'HEAD']);
  if (!headRes.ok) return 'unproven';
  const head = headRes.stdout.trim().toLowerCase();
  if (wt.mergedHeads?.some((h) => h.toLowerCase() === head)) return 'proven';
  if (wt.mergedHeads?.some((h) => isAncestor(ctx.git, wt.path, 'HEAD', h))) return 'proven';

  let errored = false;
  const pushed = ctx.git(wt.path, ['rev-list', '-n1', 'HEAD', '--not', `--remotes=${ctx.remote}`]);
  if (pushed.ok && pushed.stdout.trim() === '') return 'proven';
  if (!pushed.ok) errored = true;

  const targetRef = `${ctx.remote}/${ctx.targetBranch}`;
  const merged = ctx.git(wt.path, ['merge-tree', '--write-tree', targetRef, 'HEAD']);
  if (merged.ok) {
    const targetTree = ctx.git(wt.path, ['rev-parse', `${targetRef}^{tree}`]);
    if (targetTree.ok && merged.stdout.split(/\r?\n/)[0].trim() === targetTree.stdout.trim()) return 'proven';
    if (!targetTree.ok) errored = true;
  } else if (merged.code !== 1) {
    errored = true;
  }
  return errored ? 'unproven' : 'unpushed';
};

/**
 * The one definition of "safe to remove this worktree". Read-only: it never issues a git write, and
 * any unreadable input refuses. Checks run cheap to costly; the first refusal wins.
 */
export function assessWorktreeRemoval(wt: RemovalTarget, ctx: RemovalContext): RemovalVerdict {
  const realWt = ctx.realpath(wt.path);
  if (realWt === ctx.realMain) return refuse('main-worktree');
  if (isPathInside(ctx.realCwd, realWt)) return refuse('caller-cwd');
  if (wt.locked) return refuse('locked');
  const nested = ctx.registered.some((other) => {
    const realOther = ctx.realpath(other);
    return realOther !== realWt && isPathInside(realOther, realWt);
  });
  if (nested) return refuse('contains-worktree');

  const state = ctx.git(wt.path, [...STATUS, '--ignored', '--', ...IGNORED_STATE_PATHS]);
  if (!state.ok) return refuse('status-failed');
  if (state.stdout.trim() !== '') return refuse('ignored-campaign-state');

  const claimed = issuesOf(wt).some((n) => ctx.peerClaims[n] !== undefined || ctx.ownClaims?.has(Number(n)));
  if (claimed) return refuse('active-claim');
  if (ctx.peersUnreadable) return refuse('peers-unreadable');

  if (ctx.graceMs !== undefined) {
    const recent = recentActivity(wt, ctx, ctx.graceMs);
    if (recent) return recent;
  }

  const status = ctx.git(wt.path, STATUS);
  if (!status.ok) return refuse('status-failed');
  if (status.stdout.trim() !== '') return refuse('dirty-worktree');

  const proof = unpushedProof(wt, ctx);
  if (proof === 'unpushed') return refuse('unpushed-commits');
  if (proof === 'unproven') return refuse('unpushed-unproven');
  return { ok: true };
}

/** True when `realWt` is a `wt-*` directory whose parent is one of `allowedParents` (all realpaths). */
export const isCampaignWorktreePath = (realWt: string, allowedParents: readonly string[]): boolean =>
  path.basename(realWt).startsWith('wt-') && allowedParents.includes(path.dirname(realWt));

const PROTECTED_BRANCH = /^(main|master|develop|dev|release\/.+|hotfix\/.+)$/;

/** Per-worktree outcome of the stale sweep. */
export type StaleWorktreeResult = {
  path: string;
  branch: string | null;
  signal: 'merged' | 'gone' | 'detached' | null;
  outcome: 'removed' | 'would-remove' | 'refused' | 'skipped' | 'failed';
  reason?: StaleReason;
  /** git's stderr for a `failed` removal. */
  detail?: string;
};

/** Aggregate counts and per-worktree results of the stale sweep. */
export type StaleWorktreeReport = {
  swept: number;
  removed: number;
  refused: number;
  results: StaleWorktreeResult[];
};

export type SweepStaleWorktreesOptions = {
  repoRoot: string;
  /** Registered worktrees as listed now (main first). */
  worktrees: WorktreeEntry[];
  /** The campaign's scratch root: `scratchpad_dir`, else the per-repo default. */
  worktreeRoot: string;
  /** Loaded only when at least one worktree is a candidate. */
  prLists: PrListReader;
  git: GitRunner;
  realpath: (p: string) => string;
  callerCwd: string;
  lane: string | null;
  remote: string;
  targetBranch: string;
  dryRun: boolean;
  peerClaims: Readonly<Record<string, string>>;
  peersUnreadable: boolean;
  ownClaims: ReadonlySet<number>;
  graceMs?: number;
  nowMs?: number;
  mtimeMs?: (p: string) => number | null;
};

type Selection = { entry: WorktreeEntry; branch: string | null; skip?: StaleReason };

const select = (entry: WorktreeEntry, roots: readonly string[], opts: SweepStaleWorktreesOptions): Selection => {
  const branch = entry.branch ?? null;
  if (!isCampaignWorktreePath(opts.realpath(entry.path), roots)) return { entry, branch, skip: 'out-of-scope' };
  if (!branch) return { entry, branch };
  if (PROTECTED_BRANCH.test(branch) || branch === opts.targetBranch) return { entry, branch, skip: 'protected-branch' };
  if (!branch.includes('/') || !ownLanes(opts.lane).has(branch.split('/')[0])) return { entry, branch, skip: 'other-lane' };
  return { entry, branch };
};

const readRefs = (git: GitRunner, repoRoot: string, format: string, refs: string): Map<string, string> => {
  const res = git(repoRoot, ['for-each-ref', `--format=${format}`, refs]);
  if (!res.ok) throw new Error(`git for-each-ref ${refs} failed: ${res.stderr.trim()}`);
  const out = new Map<string, string>();
  for (const line of res.stdout.split(/\r?\n/)) {
    if (!line) continue;
    const [name, value = ''] = line.split('\t');
    out.set(name, value);
  }
  return out;
};

/**
 * Removes campaign worktrees whose branch is merged or gone, and only worktrees: no branch is ever
 * deleted. Scope is by path (`wt-*` under the scratch root or any registered worktree's
 * `.blackhole/.tmp`), never by branch name alone. The whole plan is assessed before the first removal.
 */
export async function sweepStaleWorktrees(opts: SweepStaleWorktreesOptions): Promise<StaleWorktreeReport> {
  const { git, realpath } = opts;
  const [main, ...linked] = opts.worktrees;
  const roots = [opts.worktreeRoot, ...opts.worktrees.map((w) => path.join(w.path, '.blackhole', '.tmp'))].map((p) => realpath(p));

  const selected = linked.map((entry) => select(entry, roots, opts));

  let lists: PrLists = { open: [], closed: [], openTruncated: false, closedTruncated: false };
  let upstreamTrack = new Map<string, string>();
  let remoteRefs = new Map<string, string>();
  const branches = selected.flatMap((s) => (s.skip === undefined && s.branch !== null ? [s.branch] : []));
  if (branches.length > 0) {
    lists = await opts.prLists(branches);
    upstreamTrack = readRefs(git, opts.repoRoot, '%(refname:short)\t%(upstream:track)', 'refs/heads/');
    remoteRefs = readRefs(git, opts.repoRoot, '%(refname)\t', `refs/remotes/${opts.remote}/`);
  }

  const ctx: RemovalContext = {
    git,
    realpath,
    realMain: realpath(main?.path ?? opts.repoRoot),
    realCwd: realpath(opts.callerCwd),
    registered: opts.worktrees.map((w) => w.path),
    remote: opts.remote,
    targetBranch: opts.targetBranch,
    peerClaims: opts.peerClaims,
    peersUnreadable: opts.peersUnreadable,
    ownClaims: opts.ownClaims,
    graceMs: opts.graceMs ?? WORKTREE_ACTIVITY_GRACE_MS,
    nowMs: opts.nowMs,
    mtimeMs: opts.mtimeMs,
  };

  const results: StaleWorktreeResult[] = [];
  const toRemove: StaleWorktreeResult[] = [];
  for (const s of selected) {
    const base = { path: s.entry.path, branch: s.branch };
    if (s.skip) {
      results.push({ ...base, signal: null, outcome: 'skipped', reason: s.skip });
      continue;
    }
    if (s.branch === null) {
      if (!isAncestor(git, s.entry.path, 'HEAD', `${opts.remote}/${opts.targetBranch}`)) {
        results.push({ ...base, signal: null, outcome: 'skipped', reason: 'detached-head' });
        continue;
      }
      const verdict = assessWorktreeRemoval({ path: s.entry.path, branch: null, locked: s.entry.locked }, ctx);
      if (!verdict.ok) {
        results.push({ ...base, signal: 'detached', outcome: 'refused', reason: verdict.reason });
        continue;
      }
      const row: StaleWorktreeResult = { ...base, signal: 'detached', outcome: opts.dryRun ? 'would-remove' : 'removed' };
      results.push(row);
      if (!opts.dryRun) toRemove.push(row);
      continue;
    }
    const branch = s.branch;
    const merged = lists.closed.filter((p) => p.headRefName === branch && p.state === 'MERGED');
    const hasClosed = lists.closed.some((p) => p.headRefName === branch);
    const gone = upstreamTrack.get(branch) === '[gone]' || (hasClosed && !remoteRefs.has(`refs/remotes/${opts.remote}/${branch}`));
    const signal = merged.length > 0 ? 'merged' : gone ? 'gone' : null;
    if (signal === null) {
      results.push({ ...base, signal, outcome: 'skipped', reason: lists.closedTruncated ? 'closed-list-truncated' : 'not-stale' });
      continue;
    }
    if (lists.open.some((p) => p.headRefName === branch)) {
      results.push({ ...base, signal, outcome: 'skipped', reason: 'open-pr' });
      continue;
    }
    if (lists.openTruncated) {
      results.push({ ...base, signal, outcome: 'skipped', reason: 'open-list-truncated' });
      continue;
    }
    const mergedHeads = merged.flatMap((p) => (p.headRefOid ? [p.headRefOid] : []));
    const verdict = assessWorktreeRemoval({ path: s.entry.path, branch, locked: s.entry.locked, mergedHeads }, ctx);
    if (!verdict.ok) {
      results.push({ ...base, signal, outcome: 'refused', reason: verdict.reason });
      continue;
    }
    const row: StaleWorktreeResult = { ...base, signal, outcome: opts.dryRun ? 'would-remove' : 'removed' };
    results.push(row);
    if (!opts.dryRun) toRemove.push(row);
  }

  for (const row of toRemove) {
    const res = git(opts.repoRoot, ['worktree', 'remove', row.path]);
    if (!res.ok) {
      row.outcome = 'failed';
      row.reason = 'remove-failed';
      row.detail = res.stderr.trim();
    }
  }
  if (toRemove.length > 0) git(opts.repoRoot, ['worktree', 'prune']);

  return {
    swept: results.length,
    removed: results.filter((r) => r.outcome === 'removed').length,
    refused: results.filter((r) => r.outcome === 'refused').length,
    results,
  };
}
