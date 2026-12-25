import * as fs from 'fs';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { isCampaignWorkerBranch } from './campaign-branch.ts';
import type { ForgeAdapter, ForgePr } from './forge-adapter/types.ts';
import { GIT_REPO_ENV_VARS } from './git-env-guard.ts';
import { gitFailureText, gitSpawnGuard } from './git-network.ts';
import { assessWorktreeRemoval, type PrListReader, type RemovalContext, type RemovalRefusal, type StaleWorktreeReport } from './worktree-removal.ts';

export type GitRun = { ok: boolean; code: number; stdout: string; stderr: string };
export type GitRunner = (cwd: string, args: string[]) => GitRun;

export type LocalBranchInfo = { branch: string; sha: string };
export type WorktreeEntry = { path: string; head?: string; branch?: string; bare?: boolean; locked?: boolean };

export type StepOutcome =
  | 'removed'
  | 'deleted'
  | 'already-absent'
  | 'not-applicable'
  | 'skipped'
  | 'refused'
  | 'failed'
  | 'would-remove'
  | 'would-delete';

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

const HEX_40 = /^[0-9a-f]{40}$/i;

/** The forge reads of a sweep. */
export type PrReads = Pick<ForgeAdapter, 'prList' | 'closedPrsOf'>;

const PR_LIST_START_LIMIT = 100;
const PR_LIST_MAX_LIMIT = 6400;

/**
 * Reads the whole open PR list. `prList` takes only a limit, so a list is complete when it comes back
 * shorter than the limit asked for; a full page grows the limit (x4) and re-reads, up to
 * PR_LIST_MAX_LIMIT, past which the list is reported `truncated` rather than trusted.
 */
async function listOpenPrs(adapter: Pick<ForgeAdapter, 'prList'>): Promise<{ prs: ForgePr[]; truncated: boolean }> {
  for (let limit = PR_LIST_START_LIMIT; ; limit *= 4) {
    const prs = await adapter.prList({ state: 'open', limit });
    if (prs.length < limit) return { prs, truncated: false };
    if (limit >= PR_LIST_MAX_LIMIT) return { prs, truncated: true };
  }
}

/**
 * The PR lists the passes of one sweep share: the open list is read once, and the closed PRs once per branch. The first
 * read also covers `later`, the branches a later pass will ask for, because not every forge can look up a single branch.
 */
export const prListReader = (adapter: PrReads, later: () => readonly string[] = () => []): PrListReader => {
  let open: ReturnType<typeof listOpenPrs> | undefined;
  const asked = new Set<string>();
  const closed: ForgePr[] = [];
  let closedTruncated = false;
  return async (branches) => {
    const missing = [...new Set([...branches, ...(asked.size === 0 ? later() : [])])].filter((branch) => !asked.has(branch));
    const [openList, found] = await Promise.all([
      (open ??= listOpenPrs(adapter)),
      missing.length > 0 ? adapter.closedPrsOf(missing) : { prs: [], truncated: false },
    ]);
    for (const branch of missing) asked.add(branch);
    closed.push(...found.prs);
    closedTruncated ||= found.truncated;
    return { open: openList.prs, closed, openTruncated: openList.truncated, closedTruncated };
  };
};

/** Default git runner: runs `git -C <cwd>` with inherited GIT_DIR/GIT_WORK_TREE/GIT_INDEX_FILE cleared. */
export const defaultGit: GitRunner = (cwd, args) => {
  const env = { ...process.env };
  for (const name of GIT_REPO_ENV_VARS) delete env[name];
  const res = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf-8', ...gitSpawnGuard(args, env) });
  return {
    ok: res.status === 0,
    code: res.status ?? -1,
    stdout: res.stdout ?? '',
    stderr: gitFailureText(res),
  };
};

/** `fs.realpathSync` that returns the input unchanged when the path cannot be resolved. */
export const safeRealpath = (p: string): string => {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
};

/** Parses `git worktree list --porcelain` stanzas into structured entries. */
export const parseWorktreeList = (porcelain: string): WorktreeEntry[] => {
  const entries: WorktreeEntry[] = [];
  let current: WorktreeEntry | null = null;
  for (const rawLine of porcelain.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) {
      if (current) {
        entries.push(current);
        current = null;
      }
      continue;
    }
    if (line.startsWith('worktree ')) {
      if (current) entries.push(current);
      current = { path: line.slice('worktree '.length) };
    } else if (current && line.startsWith('HEAD ')) {
      current.head = line.slice('HEAD '.length);
    } else if (current && line.startsWith('branch ')) {
      current.branch = line.slice('branch '.length).replace(/^refs\/heads\//, '');
    } else if (current && line === 'bare') {
      current.bare = true;
    } else if (current && (line === 'locked' || line.startsWith('locked '))) {
      current.locked = true;
    }
  }
  if (current) entries.push(current);
  return entries;
};

/** Parses `git for-each-ref --format='%(refname:short)|%(objectname)' refs/heads/`. */
export const parseLocalBranches = (output: string): LocalBranchInfo[] =>
  output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const idx = line.lastIndexOf('|');
      return idx === -1 ? null : { branch: line.slice(0, idx), sha: line.slice(idx + 1) };
    })
    .filter((row): row is LocalBranchInfo => row !== null && row.branch !== '');

const isNewerMergedPr = (candidate: ForgePr, current: ForgePr): boolean => {
  const tc = candidate.mergedAt ? Date.parse(candidate.mergedAt) : 0;
  const tcur = current.mergedAt ? Date.parse(current.mergedAt) : 0;
  if (tc !== tcur) return tc > tcur;
  return candidate.number > current.number;
};

const indexOpenPrs = (openPrs: readonly ForgePr[]): { byHead: Map<string, ForgePr>; bases: Set<string> } => {
  const byHead = new Map<string, ForgePr>();
  const bases = new Set<string>();
  for (const pr of openPrs) {
    if (!byHead.has(pr.headRefName)) byHead.set(pr.headRefName, pr);
    if (pr.baseRefName) bases.add(pr.baseRefName);
  }
  return { byHead, bases };
};

const indexClosedPrs = (
  closedPrs: readonly ForgePr[],
): { latestMergedByHead: Map<string, ForgePr>; firstClosedByHead: Map<string, ForgePr> } => {
  const latestMergedByHead = new Map<string, ForgePr>();
  const firstClosedByHead = new Map<string, ForgePr>();
  for (const pr of closedPrs) {
    if (!firstClosedByHead.has(pr.headRefName)) firstClosedByHead.set(pr.headRefName, pr);
    if (pr.state === 'MERGED') {
      const prev = latestMergedByHead.get(pr.headRefName);
      if (!prev || isNewerMergedPr(pr, prev)) latestMergedByHead.set(pr.headRefName, pr);
    }
  }
  return { latestMergedByHead, firstClosedByHead };
};

/** Refs per `git ls-remote` call, so the command line stays far below the Windows limit. */
const LS_REMOTE_MAX_REFS = 100;

type RemoteHead = { ok: true; sha: string | null } | { ok: false; reason: string };

/** Parses `git ls-remote --heads` stdout into a `branch -> sha` map. */
export const parseLsRemoteHeads = (stdout: string): Map<string, string> => {
  const heads = new Map<string, string>();
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = /^(\S+)\s+refs\/heads\/(.+)$/.exec(line);
    if (match) heads.set(match[2], match[1]);
  }
  return heads;
};

/** The remote tip of each branch, `LS_REMOTE_MAX_REFS` per git call; a failed call fails every branch it asked for. */
const fetchRemoteHeads = (branches: readonly string[], remote: string, repoRoot: string, git: GitRunner): Map<string, RemoteHead> => {
  const results = new Map<string, RemoteHead>();
  for (let i = 0; i < branches.length; i += LS_REMOTE_MAX_REFS) {
    const chunk = branches.slice(i, i + LS_REMOTE_MAX_REFS);
    const lsRes = git(repoRoot, ['ls-remote', '--heads', remote, ...chunk.map((b) => `refs/heads/${b}`)]);
    const heads = parseLsRemoteHeads(lsRes.stdout);
    for (const branch of chunk) {
      results.set(
        branch,
        lsRes.ok ? { ok: true, sha: heads.get(branch) ?? null } : { ok: false, reason: lsRes.stderr.trim() || 'ls-remote-failed' },
      );
    }
  }
  return results;
};

const cleanupWorktree = (
  wt: WorktreeEntry | null,
  mergedPr: ForgePr,
  repoRoot: string,
  dryRun: boolean,
  git: GitRunner,
  ctx: RemovalContext,
): WorktreeStepResult => {
  if (!wt) return { path: null, outcome: 'not-applicable' };
  const mergedHeads = mergedPr.headRefOid ? [mergedPr.headRefOid] : [];
  const verdict = assessWorktreeRemoval({ path: wt.path, branch: wt.branch, locked: wt.locked, mergedHeads }, ctx);
  if (!verdict.ok) return { path: wt.path, outcome: 'refused', reason: verdict.reason };
  if (dryRun) return { path: wt.path, outcome: 'would-remove' };

  const removeRes = git(repoRoot, ['worktree', 'remove', wt.path]);
  if (removeRes.ok) return { path: wt.path, outcome: 'removed' };
  return { path: wt.path, outcome: 'failed', reason: removeRes.stderr.trim() || 'worktree-remove-failed' };
};

const cleanupLocalBranch = (
  branch: string,
  localSha: string,
  mergedPr: ForgePr,
  worktree: WorktreeStepResult,
  repoRoot: string,
  dryRun: boolean,
  git: GitRunner,
): StepResult => {
  const wtCleared = ['not-applicable', 'removed', 'would-remove'].includes(worktree.outcome);
  if (!wtCleared) return { outcome: 'skipped', reason: `worktree-${worktree.outcome}:${worktree.reason ?? 'kept'}` };
  const prHead = mergedPr.headRefOid;
  if (!prHead || !HEX_40.test(prHead)) return { outcome: 'refused', reason: 'missing-pr-head-sha' };
  if (localSha.toLowerCase() !== prHead.toLowerCase()) return { outcome: 'refused', reason: 'local-tip-mismatch' };
  if (dryRun) return { outcome: 'would-delete' };

  const delRes = git(repoRoot, ['branch', '-D', branch]);
  if (delRes.ok) return { outcome: 'deleted' };
  return { outcome: 'failed', reason: delRes.stderr.trim() || 'local-branch-delete-failed' };
};

const cleanupRemoteBranch = (
  branch: string,
  mergedPr: ForgePr,
  openBases: ReadonlySet<string>,
  openListTruncated: boolean,
  remote: string,
  repoRoot: string,
  dryRun: boolean,
  git: GitRunner,
  remoteHead: RemoteHead | undefined,
): StepResult => {
  if (openListTruncated) return { outcome: 'skipped', reason: 'open-list-truncated' };
  if (openBases.has(branch)) return { outcome: 'skipped', reason: 'stacked-child-base' };
  if (!remoteHead?.ok) return { outcome: 'failed', reason: remoteHead?.reason ?? 'ls-remote-failed' };
  const remoteTip = remoteHead.sha;
  if (!remoteTip) return { outcome: 'already-absent' };
  const prHead = mergedPr.headRefOid;
  if (!prHead || !HEX_40.test(prHead)) return { outcome: 'refused', reason: 'missing-pr-head-sha' };
  if (remoteTip.toLowerCase() !== prHead.toLowerCase()) return { outcome: 'refused', reason: 'remote-tip-mismatch' };
  if (dryRun) return { outcome: 'would-delete' };

  // The tip was read before the sweep began. The lease makes the remote refuse the delete when the branch moved since.
  const pushRes = git(repoRoot, ['push', remote, '--delete', `refs/heads/${branch}`, `--force-with-lease=refs/heads/${branch}:${remoteTip}`]);
  if (pushRes.ok) return { outcome: 'deleted' };
  if (pushRes.stderr.includes('stale info')) {
    // Git answers the same for a branch that moved and one that is gone, so read this one again.
    const now = fetchRemoteHeads([branch], remote, repoRoot, git).get(branch);
    if (!now?.ok) return { outcome: 'failed', reason: now?.reason ?? 'ls-remote-failed' };
    return now.sha === null ? { outcome: 'already-absent' } : { outcome: 'refused', reason: 'remote-tip-mismatch' };
  }
  return { outcome: 'failed', reason: pushRes.stderr.trim() || 'remote-delete-failed' };
};

const classifyStatus = (
  dryRun: boolean,
  worktree: WorktreeStepResult,
  local: StepResult,
  remote: StepResult,
): BranchCleanupStatus => {
  if (dryRun) return 'dry-run';
  const steps = [worktree.outcome, local.outcome, remote.outcome];
  const mutated = worktree.outcome === 'removed' || local.outcome === 'deleted' || remote.outcome === 'deleted';
  const hadProblem = steps.some((o) => o === 'failed' || o === 'refused');
  if (mutated && !hadProblem) return 'cleaned';
  if (mutated) return 'partial';
  return 'skipped';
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

/**
 * Sweeps local campaign worker branches (`isCampaignWorkerBranch`) whose PR is merged with no open
 * PR remaining, removing clean non-main/non-cwd worktrees, deleting local branches matching the
 * merged PR head SHA, and deleting remote branches whose tip equals the merged PR head unless an open PR targets them as base
 * or the open-PR list is truncated.
 */
export async function sweepMergedBranches(opts: SweepMergedBranchesOptions): Promise<MergedBranchCleanupReport> {
  const git = opts.git ?? defaultGit;
  const realpath = opts.realpath ?? safeRealpath;
  const remote = opts.remote ?? 'origin';
  const dryRun = opts.dryRun ?? false;
  const lane = opts.lane ?? null;

  const refsRes = git(opts.repoRoot, ['for-each-ref', '--format=%(refname:short)|%(objectname)', 'refs/heads/']);
  if (!refsRes.ok) throw new Error(`git for-each-ref failed: ${refsRes.stderr.trim()}`);

  const candidates = parseLocalBranches(refsRes.stdout).filter(
    ({ branch }) => isCampaignWorkerBranch(branch, lane) && (!opts.branch || branch === opts.branch),
  );
  if (candidates.length === 0) {
    return { lane, dryRun, swept: 0, cleaned: 0, skipped: 0, failed: 0, results: [], errors: [] };
  }

  const wtRes = git(opts.repoRoot, ['worktree', 'list', '--porcelain']);
  if (!wtRes.ok) throw new Error(`git worktree list failed: ${wtRes.stderr.trim()}`);

  const lists = await (opts.prLists ?? prListReader(opts.adapter))(candidates.map((c) => c.branch));
  const { open: openPrs, closed: closedPrs } = lists;

  const worktrees = parseWorktreeList(wtRes.stdout);
  const realMain = realpath(worktrees[0]?.path ?? opts.repoRoot);
  const realCwd = realpath(opts.callerCwd ?? opts.repoRoot);
  const worktreeByBranch = new Map<string, WorktreeEntry>();
  for (const wt of worktrees) {
    if (wt.branch && !worktreeByBranch.has(wt.branch)) worktreeByBranch.set(wt.branch, wt);
  }
  const removalCtx: RemovalContext = {
    git, realpath, realMain, realCwd, remote,
    registered: worktrees.map((w) => w.path),
    targetBranch: opts.targetBranch ?? 'main',
    peerClaims: opts.peerClaims ?? {},
    peersUnreadable: opts.peersUnreadable ?? false,
  };

  const { byHead: openPrByHead, bases: openBases } = indexOpenPrs(openPrs);
  const { latestMergedByHead, firstClosedByHead } = indexClosedPrs(closedPrs);

  const remoteCandidates = lists.openTruncated
    ? []
    : candidates
        .map((c) => c.branch)
        .filter((branch) => !openPrByHead.has(branch) && latestMergedByHead.has(branch) && !openBases.has(branch));
  const remoteHeads = fetchRemoteHeads(remoteCandidates, remote, opts.repoRoot, git);

  const results: BranchCleanupEntry[] = [];
  const errors: string[] = [];

  for (const { branch, sha } of candidates) {
    const wt = worktreeByBranch.get(branch) ?? null;
    const wtPath = wt?.path ?? null;
    const openPr = openPrByHead.get(branch);
    if (openPr) {
      results.push({
        branch,
        pr: openPr.number,
        status: 'skipped',
        worktree: { path: wtPath, outcome: 'skipped', reason: 'open-pr' },
        local: { outcome: 'skipped', reason: 'open-pr' },
        remote: { outcome: 'skipped', reason: 'open-pr' },
      });
      continue;
    }

    const mergedPr = latestMergedByHead.get(branch) ?? null;
    if (!mergedPr) {
      const closedUnmerged = firstClosedByHead.get(branch);
      const reason = lists.closedTruncated ? 'closed-list-truncated' : closedUnmerged ? 'closed-unmerged' : 'no-merged-pr';
      results.push({
        branch,
        pr: closedUnmerged?.number ?? null,
        status: 'skipped',
        worktree: { path: wtPath, outcome: 'skipped', reason },
        local: { outcome: 'skipped', reason },
        remote: { outcome: 'skipped', reason },
      });
      continue;
    }

    const worktree = cleanupWorktree(wt, mergedPr, opts.repoRoot, dryRun, git, removalCtx);
    const local = cleanupLocalBranch(branch, sha, mergedPr, worktree, opts.repoRoot, dryRun, git);
    const remoteStep = cleanupRemoteBranch(
      branch,
      mergedPr,
      openBases,
      lists.openTruncated,
      remote,
      opts.repoRoot,
      dryRun,
      git,
      remoteHeads.get(branch),
    );

    if (worktree.outcome === 'failed') errors.push(`${branch} worktree remove: ${worktree.reason}`);
    if (local.outcome === 'failed') errors.push(`${branch} local delete: ${local.reason}`);
    if (remoteStep.outcome === 'failed') errors.push(`${branch} remote delete: ${remoteStep.reason}`);

    results.push({
      branch,
      pr: mergedPr.number,
      status: classifyStatus(dryRun, worktree, local, remoteStep),
      worktree,
      local,
      remote: remoteStep,
    });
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
