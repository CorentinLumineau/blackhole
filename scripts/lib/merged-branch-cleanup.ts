import * as fs from 'fs';
import * as path from 'path';
import { isCampaignWorkerBranch } from './campaign-branch.ts';
import type { ForgePr } from './forge-adapter/types.ts';
import { indexClosedPrs, indexOpenPrs, prListReader, type PrReads } from './branch-cleanup-prs.ts';
import {
  defaultGit,
  fetchRemoteHeads,
  indexWorktreesByBranch,
  parseLocalBranches,
  parseLsRemoteHeads,
  parseWorktreeList,
  type GitRun,
  type GitRunner,
  type LocalBranchInfo,
  type RemoteHead,
  type WorktreeEntry,
} from './git-worktree-refs.ts';
import { assessWorktreeRemoval, type PrListReader, type RemovalContext, type RemovalRefusal, type StaleWorktreeReport } from './worktree-removal.ts';

export { defaultGit, parseLocalBranches, parseLsRemoteHeads, parseWorktreeList, prListReader };
export type { GitRun, GitRunner, LocalBranchInfo, PrReads, WorktreeEntry };

/** `fs.realpathSync` that returns the resolved input path when realpath cannot be resolved. */
export const safeRealpath = (p: string): string => {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
};

export type StepOutcome =
  | 'removed' | 'deleted' | 'already-absent' | 'not-applicable'
  | 'skipped' | 'refused' | 'failed' | 'would-remove' | 'would-delete';

export type StepResult = { outcome: StepOutcome; reason?: RemovalRefusal | string };
export type WorktreeStepResult = StepResult & { path: string | null };
export type BranchCleanupStatus = 'cleaned' | 'partial' | 'skipped' | 'dry-run';

export type BranchCleanupEntry = {
  branch: string;
  pr: number | null;
  status: BranchCleanupStatus;
  worktree: WorktreeStepResult;
  local: StepResult;
  remote: StepResult;
};

export type MergedBranchCleanupReport = {
  /** Set by the CLI after the stale-worktree pass runs. */
  stale_worktrees?: StaleWorktreeReport;
  lane: string | null;
  dryRun: boolean;
  swept: number;
  cleaned: number;
  skipped: number;
  failed: number;
  results: BranchCleanupEntry[];
  errors: string[];
};

export type SweepMergedBranchesOptions = {
  repoRoot: string;
  callerCwd?: string;
  lane?: string | null;
  branch?: string;
  /** The branch worktrees must be merged into; defaults to `main`. */
  targetBranch?: string;
  remote?: string;
  dryRun?: boolean;
  adapter: PrReads;
  git?: GitRunner;
  realpath?: (p: string) => string;
  /** Shared PR lists; read from `adapter` when omitted. */
  prLists?: PrListReader;
  /** Issue number to live peer session, from the peer registry. */
  peerClaims?: Readonly<Record<string, string>>;
  peersUnreadable?: boolean;
};

type SweepContext = {
  repoRoot: string;
  remote: string;
  dryRun: boolean;
  git: GitRunner;
  removalCtx: RemovalContext;
  worktreeByBranch: ReadonlyMap<string, WorktreeEntry>;
  openPrByHead: ReadonlyMap<string, ForgePr>;
  openBases: ReadonlySet<string>;
  openTruncated: boolean;
  closedTruncated: boolean;
  latestMergedByHead: ReadonlyMap<string, ForgePr>;
  firstClosedByHead: ReadonlyMap<string, ForgePr>;
  remoteHeads: ReadonlyMap<string, RemoteHead>;
};

const HEX_40 = /^[0-9a-f]{40}$/i;
const isValidHex40 = (sha: string | null | undefined): sha is string => Boolean(sha && HEX_40.test(sha));

const cleanupWorktree = (wt: WorktreeEntry | null, mergedPr: ForgePr, ctx: SweepContext): WorktreeStepResult => {
  if (!wt) return { path: null, outcome: 'not-applicable' };
  const mergedHeads = mergedPr.headRefOid ? [mergedPr.headRefOid] : [];
  const verdict = assessWorktreeRemoval({ path: wt.path, branch: wt.branch, locked: wt.locked, mergedHeads }, ctx.removalCtx);
  if (!verdict.ok) return { path: wt.path, outcome: 'refused', reason: verdict.reason };
  if (ctx.dryRun) return { path: wt.path, outcome: 'would-remove' };

  const removeRes = ctx.git(ctx.repoRoot, ['worktree', 'remove', wt.path]);
  if (removeRes.ok) return { path: wt.path, outcome: 'removed' };
  return { path: wt.path, outcome: 'failed', reason: removeRes.stderr.trim() || 'worktree-remove-failed' };
};

const cleanupLocalBranch = (branch: string, localSha: string, mergedPr: ForgePr, worktree: WorktreeStepResult, ctx: SweepContext): StepResult => {
  const wtCleared = ['not-applicable', 'removed', 'would-remove'].includes(worktree.outcome);
  if (!wtCleared) return { outcome: 'skipped', reason: `worktree-${worktree.outcome}:${worktree.reason ?? 'kept'}` };
  const prHead = mergedPr.headRefOid;
  if (!isValidHex40(prHead)) return { outcome: 'refused', reason: 'missing-pr-head-sha' };
  if (localSha.toLowerCase() !== prHead.toLowerCase()) return { outcome: 'refused', reason: 'local-tip-mismatch' };
  if (ctx.dryRun) return { outcome: 'would-delete' };

  const delRes = ctx.git(ctx.repoRoot, ['branch', '-D', branch]);
  if (delRes.ok) return { outcome: 'deleted' };
  return { outcome: 'failed', reason: delRes.stderr.trim() || 'local-branch-delete-failed' };
};

const checkRemotePreconditions = (branch: string, ctx: SweepContext): StepResult | { remoteTip: string } => {
  if (ctx.openTruncated) return { outcome: 'skipped', reason: 'open-list-truncated' };
  if (ctx.openBases.has(branch)) return { outcome: 'skipped', reason: 'stacked-child-base' };
  const remoteHead = ctx.remoteHeads.get(branch);
  if (!remoteHead || !remoteHead.ok) return { outcome: 'failed', reason: remoteHead ? remoteHead.reason : 'ls-remote-failed' };
  if (!remoteHead.sha) return { outcome: 'already-absent' };
  return { remoteTip: remoteHead.sha };
};

const deleteRemoteRef = (branch: string, remoteTip: string, ctx: SweepContext): StepResult => {
  // The tip was read before the sweep began. The lease makes the remote refuse the delete when the branch moved since.
  const pushRes = ctx.git(ctx.repoRoot, ['push', ctx.remote, '--delete', `refs/heads/${branch}`, `--force-with-lease=refs/heads/${branch}:${remoteTip}`]);
  if (pushRes.ok) return { outcome: 'deleted' };
  if (pushRes.stderr.includes('stale info')) {
    // Git answers the same for a branch that moved and one that is gone, so read this one again.
    const now = fetchRemoteHeads([branch], ctx.remote, ctx.repoRoot, ctx.git).get(branch);
    if (!now || !now.ok) return { outcome: 'failed', reason: now ? now.reason : 'ls-remote-failed' };
    return now.sha === null ? { outcome: 'already-absent' } : { outcome: 'refused', reason: 'remote-tip-mismatch' };
  }
  return { outcome: 'failed', reason: pushRes.stderr.trim() || 'remote-delete-failed' };
};

const cleanupRemoteBranch = (branch: string, mergedPr: ForgePr, ctx: SweepContext): StepResult => {
  const pre = checkRemotePreconditions(branch, ctx);
  if ('outcome' in pre) return pre;
  const prHead = mergedPr.headRefOid;
  if (!isValidHex40(prHead)) return { outcome: 'refused', reason: 'missing-pr-head-sha' };
  if (pre.remoteTip.toLowerCase() !== prHead.toLowerCase()) return { outcome: 'refused', reason: 'remote-tip-mismatch' };
  if (ctx.dryRun) return { outcome: 'would-delete' };
  return deleteRemoteRef(branch, pre.remoteTip, ctx);
};

const classifyStatus = (dryRun: boolean, worktree: WorktreeStepResult, local: StepResult, remote: StepResult): BranchCleanupStatus => {
  if (dryRun) return 'dry-run';
  const steps = [worktree.outcome, local.outcome, remote.outcome];
  const mutated = worktree.outcome === 'removed' || local.outcome === 'deleted' || remote.outcome === 'deleted';
  const hadProblem = steps.some((o) => o === 'failed' || o === 'refused');
  if (mutated && !hadProblem) return 'cleaned';
  if (mutated) return 'partial';
  return 'skipped';
};

const skippedEntry = (branch: string, pr: number | null, wtPath: string | null, reason: string): BranchCleanupEntry => ({
  branch,
  pr,
  status: 'skipped',
  worktree: { path: wtPath, outcome: 'skipped', reason },
  local: { outcome: 'skipped', reason },
  remote: { outcome: 'skipped', reason },
});

const collectStepErrors = (branch: string, worktree: WorktreeStepResult, local: StepResult, remote: StepResult): string[] => {
  const stepErrors: string[] = [];
  if (worktree.outcome === 'failed') stepErrors.push(`${branch} worktree remove: ${worktree.reason}`);
  if (local.outcome === 'failed') stepErrors.push(`${branch} local delete: ${local.reason}`);
  if (remote.outcome === 'failed') stepErrors.push(`${branch} remote delete: ${remote.reason}`);
  return stepErrors;
};

const unmergedSkipReason = (closedTruncated: boolean, hasClosedPr: boolean): string =>
  closedTruncated ? 'closed-list-truncated' : hasClosedPr ? 'closed-unmerged' : 'no-merged-pr';

const sweepOneBranch = ({ branch, sha }: LocalBranchInfo, ctx: SweepContext): { entry: BranchCleanupEntry; errors: string[] } => {
  const wt = ctx.worktreeByBranch.get(branch) ?? null;
  const wtPath = wt ? wt.path : null;
  const openPr = ctx.openPrByHead.get(branch);
  if (openPr) return { entry: skippedEntry(branch, openPr.number, wtPath, 'open-pr'), errors: [] };

  const mergedPr = ctx.latestMergedByHead.get(branch);
  if (!mergedPr) {
    const closedUnmerged = ctx.firstClosedByHead.get(branch);
    const reason = unmergedSkipReason(ctx.closedTruncated, Boolean(closedUnmerged));
    return { entry: skippedEntry(branch, closedUnmerged ? closedUnmerged.number : null, wtPath, reason), errors: [] };
  }

  const worktree = cleanupWorktree(wt, mergedPr, ctx);
  const local = cleanupLocalBranch(branch, sha, mergedPr, worktree, ctx);
  const remoteStep = cleanupRemoteBranch(branch, mergedPr, ctx);
  return {
    entry: { branch, pr: mergedPr.number, status: classifyStatus(ctx.dryRun, worktree, local, remoteStep), worktree, local, remote: remoteStep },
    errors: collectStepErrors(branch, worktree, local, remoteStep),
  };
};

const buildRemovalContext = (opts: SweepMergedBranchesOptions, worktrees: readonly WorktreeEntry[], git: GitRunner, remote: string): RemovalContext => {
  const realpath = opts.realpath ?? safeRealpath;
  return {
    git,
    realpath,
    realMain: realpath(worktrees[0] ? worktrees[0].path : opts.repoRoot),
    realCwd: realpath(opts.callerCwd ?? opts.repoRoot),
    remote,
    registered: worktrees.map((w) => w.path),
    targetBranch: opts.targetBranch ?? 'main',
    peerClaims: opts.peerClaims ?? {},
    peersUnreadable: opts.peersUnreadable ?? false,
  };
};

const buildSweepContext = async (opts: SweepMergedBranchesOptions, candidates: readonly LocalBranchInfo[], git: GitRunner, remote: string, dryRun: boolean): Promise<SweepContext> => {
  const wtRes = git(opts.repoRoot, ['worktree', 'list', '--porcelain']);
  if (!wtRes.ok) throw new Error(`git worktree list failed: ${wtRes.stderr.trim()}`);

  const lists = await (opts.prLists ?? prListReader(opts.adapter))(candidates.map((c) => c.branch));
  const worktrees = parseWorktreeList(wtRes.stdout);
  const { byHead: openPrByHead, bases: openBases } = indexOpenPrs(lists.open);
  const { latestMergedByHead, firstClosedByHead } = indexClosedPrs(lists.closed);
  const remoteCandidates = lists.openTruncated
    ? []
    : candidates.map((c) => c.branch).filter((branch) => !openPrByHead.has(branch) && latestMergedByHead.has(branch) && !openBases.has(branch));
  return {
    repoRoot: opts.repoRoot,
    remote,
    dryRun,
    git,
    removalCtx: buildRemovalContext(opts, worktrees, git, remote),
    worktreeByBranch: indexWorktreesByBranch(worktrees),
    openPrByHead,
    openBases,
    openTruncated: lists.openTruncated,
    closedTruncated: lists.closedTruncated,
    latestMergedByHead,
    firstClosedByHead,
    remoteHeads: fetchRemoteHeads(remoteCandidates, remote, opts.repoRoot, git),
  };
};

const selectCandidateBranches = (opts: SweepMergedBranchesOptions, git: GitRunner, lane: string | null): LocalBranchInfo[] => {
  const refsRes = git(opts.repoRoot, ['for-each-ref', '--format=%(refname:short)|%(objectname)', 'refs/heads/']);
  if (!refsRes.ok) throw new Error(`git for-each-ref failed: ${refsRes.stderr.trim()}`);
  return parseLocalBranches(refsRes.stdout).filter(
    ({ branch }) => isCampaignWorkerBranch(branch, lane) && (!opts.branch || branch === opts.branch),
  );
};

/**
 * Sweeps local campaign worker branches (`isCampaignWorkerBranch`) whose PR is merged with no open
 * PR remaining, removing clean non-main/non-cwd worktrees, deleting local branches matching the
 * merged PR head SHA, and deleting remote branches whose tip equals the merged PR head unless an open PR targets them as base
 * or the open-PR list is truncated.
 */
export async function sweepMergedBranches(opts: SweepMergedBranchesOptions): Promise<MergedBranchCleanupReport> {
  const git = opts.git ?? defaultGit;
  const remote = opts.remote ?? 'origin';
  const dryRun = opts.dryRun ?? false;
  const lane = opts.lane ?? null;

  const candidates = selectCandidateBranches(opts, git, lane);
  if (candidates.length === 0) {
    return { lane, dryRun, swept: 0, cleaned: 0, skipped: 0, failed: 0, results: [], errors: [] };
  }

  const ctx = await buildSweepContext(opts, candidates, git, remote, dryRun);
  const results: BranchCleanupEntry[] = [];
  const errors: string[] = [];
  for (const candidate of candidates) {
    const outcome = sweepOneBranch(candidate, ctx);
    results.push(outcome.entry);
    errors.push(...outcome.errors);
  }

  return {
    lane,
    dryRun,
    swept: results.length,
    cleaned: results.filter((r) => r.status === 'cleaned').length,
    skipped: results.filter((r) => r.status === 'skipped').length,
    failed: errors.length,
    results,
    errors,
  };
}
