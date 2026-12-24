import * as fs from 'fs';
import * as path from 'path';
import { booleanFlag, parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { guardForge } from './lib/boundary.ts';
import { claimAdapter, loadClaimConfig, resolveCampaignDir, runClaimCli, UsageError } from './lib/claim-cli.ts';
import { LANE_NAME, ownLanes, readLaneConfig } from './lib/lane.ts';
import {
  defaultGit,
  parseWorktreeList,
  prListReader,
  safeRealpath,
  sweepMergedBranches,
  type MergedBranchCleanupReport,
} from './lib/merged-branch-cleanup.ts';
import type { QueueJson } from './lib/campaign-status/types.ts';
import type { ForgeAdapter } from './lib/forge-adapter/types.ts';
import { readJsonFile } from './lib/fs.ts';
import { claimsOf, peerClaims } from './lib/peer-campaigns.ts';
import { sweepStaleWorktrees } from './lib/worktree-removal.ts';
import { detectForCampaign, realDeps } from './peer-campaigns.ts';
import { mainWorktreeTop, resolveWorktreeRoot } from './worktree-path.ts';

// Usage: bun run scripts/merged-branch-cleanup.ts [--campaign-dir <dir>] [--repo-root <dir>]
//        [--lane <name>] [--branch <name>] [--remote <name>] [--dry-run]
// Sweeps local campaign worker branches (`isCampaignWorkerBranch`) whose PR is merged with no open
// PR remaining: removes clean non-main/non-cwd worktrees, deletes local branches whose tip equals
// the merged PR head SHA, and deletes remote branches whose tip equals it unless used as base by an open PR (remote
// delete failures are reported in `errors`, never fatal). A second, worktree-only pass then removes
// campaign `wt-*` worktrees on merged or gone branches, and detached ones reachable from the target (never branches), each through the same
// removal guard, and reports it as `stale_worktrees`. Exit 0 on completion, 2 on bad usage,
// 1 on fatal forge/git discovery failure. `--branch` scopes the run to the branch pass only.
const USAGE =
  'usage: merged-branch-cleanup.ts [--campaign-dir <dir>] [--repo-root <dir>] [--lane <name>] [--branch <name>] [--remote <name>] [--dry-run]';

export { UsageError };

const KNOWN_KEYS = ['campaign-dir', 'repo-root', 'lane', 'branch', 'remote', 'dry-run'];

/** Runs one merged-branch cleanup sweep and returns the JSON report. */
export async function runMergedBranchCleanup(
  argv: string[],
  opts: { adapter?: ForgeAdapter } = {},
): Promise<MergedBranchCleanupReport> {
  const flags = parseFlags(argv);
  const unknown = unknownFlagKeys(flags, KNOWN_KEYS);
  if (unknown.length) throw new UsageError(`unknown flag(s): ${unknown.map((k) => `--${k}`).join(', ')}`);

  const dryRun = booleanFlag(flags, 'dry-run', (message) => {
    throw new UsageError(message);
  });

  for (const key of ['campaign-dir', 'repo-root', 'lane', 'branch', 'remote'] as const) {
    if (flags[key] === true) throw new UsageError(`--${key} needs a value`);
  }

  const campaignDir = resolveCampaignDir(flags['campaign-dir']);
  const repoRoot = path.resolve(process.cwd(), typeof flags['repo-root'] === 'string' ? flags['repo-root'] : process.cwd());
  const { config, configPath } = loadClaimConfig(campaignDir);

  if (typeof flags.lane === 'string' && !LANE_NAME.test(flags.lane)) {
    throw new UsageError('--lane must match [a-z0-9][a-z0-9._-]*');
  }
  const lane = typeof flags.lane === 'string' ? flags.lane : readLaneConfig(config).lane;
  const branch = typeof flags.branch === 'string' ? flags.branch : undefined;
  const remote = typeof flags.remote === 'string' ? flags.remote : 'origin';

  if (!opts.adapter) guardForge(campaignDir, config as Record<string, unknown>, process.env, { checkout: repoRoot, remote });
  const adapter = claimAdapter(campaignDir, config, configPath, 'read', opts.adapter);
  const extra = config as { target_branch?: unknown };
  const targetBranch = typeof extra.target_branch === 'string' && extra.target_branch ? extra.target_branch : 'main';
  const detected = detectForCampaign(campaignDir);
  const peers = peerClaims(detected?.peers ?? []);
  const peersUnreadable = (detected?.unreadable ?? 0) > 0;

  const worktreeBranches = (): string[] =>
    branch
      ? []
      : parseWorktreeList(defaultGit(repoRoot, ['worktree', 'list', '--porcelain']).stdout).flatMap((wt) =>
          wt.branch?.includes('/') && ownLanes(lane).has(wt.branch.split('/')[0]) ? [wt.branch] : [],
        );
  const prLists = prListReader(adapter, worktreeBranches);

  const report = await sweepMergedBranches({
    repoRoot,
    callerCwd: process.cwd(),
    lane,
    branch,
    remote,
    dryRun,
    adapter,
    prLists,
    targetBranch,
    peerClaims: peers,
    peersUnreadable,
  });
  if (branch) return report;

  const queuePath = path.join(campaignDir, 'queue.json');
  let ownClaims: Set<number>;
  try {
    ownClaims = new Set(claimsOf(fs.existsSync(queuePath) ? (readJsonFile(queuePath, queuePath) as QueueJson) : null));
  } catch (error) {
    report.errors.push(`stale worktree pass skipped: queue.json unreadable (${(error as Error).message})`);
    report.failed = report.errors.length;
    return report;
  }

  const listing = defaultGit(repoRoot, ['worktree', 'list', '--porcelain']);
  if (!listing.ok) throw new Error(`git worktree list failed: ${listing.stderr.trim()}`);
  const worktreeRoot = resolveWorktreeRoot(config, campaignDir, undefined, mainWorktreeTop(path.dirname(campaignDir), realDeps.git));
  const stale = await sweepStaleWorktrees({
    repoRoot,
    worktrees: parseWorktreeList(listing.stdout),
    worktreeRoot,
    prLists,
    git: defaultGit,
    realpath: safeRealpath,
    callerCwd: process.cwd(),
    lane,
    remote,
    targetBranch,
    dryRun,
    peerClaims: peers,
    peersUnreadable,
    ownClaims,
  });
  for (const r of stale.results) {
    if (r.outcome === 'failed') report.errors.push(`${r.branch ?? r.path} stale worktree remove: ${r.detail || r.reason}`);
  }
  report.failed = report.errors.length;
  report.stale_worktrees = stale;
  return report;
}

const main = (): Promise<void> =>
  runClaimCli('merged-branch-cleanup', USAGE, async () => {
    const report = await runMergedBranchCleanup(process.argv.slice(2));
    console.log(JSON.stringify(report));
  });

if (import.meta.main) await main();
