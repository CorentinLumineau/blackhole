#!/usr/bin/env bun
import * as path from 'path';
import { booleanFlag, parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { claimAdapter, loadClaimConfig, resolveCampaignDir, runClaimCli, UsageError } from './lib/claim-cli.ts';
import type { ForgeAdapter } from './lib/forge-adapter/types.ts';
import { defaultGit } from './lib/git-worktree-refs.ts';
import { adapterSnapshotIo, buildOpenPrSnapshot } from './lib/open-pr-snapshot.ts';
import { resolveTargetBranch } from './lib/plan-base.ts';
import { cleanStagedFolders, type KeepReason, type Kept, type StagedFolderCleanupReport } from './lib/staged-folder-cleanup.ts';
import { staleTrackedStateReason } from './lib/state-write-guard.ts';
import { createGitTargetReader } from './staged-promotion-sweep.ts';

// Deletes `.blackhole/staged/<issue>/` once the issue is closed and the target branch holds its documents. Prints
// {dryRun, swept, deleted, kept, errors}: `kept` lists issue numbers per reason, and `details` names the file or
// target behind the reason when --issue is given. Reads `origin/<target_branch>` as last fetched.
// Exit 0 on completion, 2 on bad usage, 1 when the target branch or the state cannot be read or written.
const USAGE = 'usage: staged-folder-cleanup.ts --campaign-dir <abs .blackhole> --repo-root <abs> [--issue <N>] [--dry-run]';
const KNOWN_KEYS = ['campaign-dir', 'repo-root', 'issue', 'dry-run'];

export type CleanupOutput = Omit<StagedFolderCleanupReport, 'kept'> & { kept: Partial<Record<KeepReason, number[]>>; details?: Kept[] };

export async function runStagedFolderCleanup(argv: string[], opts: { adapter?: ForgeAdapter; limit?: number } = {}): Promise<CleanupOutput> {
  const flags = parseFlags(argv);
  const unknown = unknownFlagKeys(flags, KNOWN_KEYS);
  if (unknown.length) throw new UsageError(`unknown flag(s): ${unknown.map((k) => `--${k}`).join(', ')}`);
  const dryRun = booleanFlag(flags, 'dry-run', (message) => {
    throw new UsageError(message);
  });
  if (typeof flags['campaign-dir'] !== 'string' || typeof flags['repo-root'] !== 'string') throw new UsageError('--campaign-dir and --repo-root are required');
  if ('issue' in flags && (typeof flags.issue !== 'string' || !/^[1-9]\d*$/.test(flags.issue))) throw new UsageError('--issue must be a positive integer');
  const issue = flags.issue as string | undefined;
  const campaignDir = resolveCampaignDir(flags['campaign-dir']);
  const repoRoot = path.resolve(flags['repo-root']);

  const ref = `origin/${resolveTargetBranch(campaignDir)}`;
  if (!defaultGit(repoRoot, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).ok) throw new Error(`cannot read ${ref} in ${repoRoot}`);
  const { config, configPath } = loadClaimConfig(campaignDir);
  const adapter = claimAdapter(campaignDir, config, configPath, 'read', opts.adapter);

  const report = await cleanStagedFolders({
    campaignDir,
    repoRoot,
    issue,
    dryRun,
    limit: opts.limit,
    target: createGitTargetReader(repoRoot, ref),
    adapter,
    openPrs: () => buildOpenPrSnapshot(adapterSnapshotIo(adapter, repoRoot, path.join(campaignDir, 'pr-files-cache.json'))),
    assertWritable: () => {
      const refusal = staleTrackedStateReason(path.join(campaignDir, 'staged'));
      if (refusal) throw new Error(refusal);
    },
  });
  const kept: CleanupOutput['kept'] = {};
  for (const k of report.kept) (kept[k.reason] ??= []).push(k.issue);
  return { ...report, kept, ...(issue ? { details: report.kept } : {}) };
}

if (import.meta.main) {
  await runClaimCli('staged-folder-cleanup', USAGE, async () => {
    console.log(JSON.stringify(await runStagedFolderCleanup(process.argv.slice(2))));
  });
}
