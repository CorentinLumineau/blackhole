#!/usr/bin/env bun
import { spawnSync } from 'child_process';
import * as path from 'path';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import type { QueueJson } from './lib/campaign-status/types.ts';
import { claimAdapter, loadClaimConfig, resolveCampaignDir, runClaimCli, UsageError } from './lib/claim-cli.ts';
import type { ForgeAdapter } from './lib/forge-adapter/types.ts';
import { readJsonFile } from './lib/fs.ts';
import { applyClaim, claimMilestone, INITIATIVE_LANE, reusableArtifacts } from './lib/initiative-claim.ts';
import { DEFAULT_CLAIM_LEASE_HOURS, ownLanes, readLaneConfig } from './lib/lane.ts';
import { installStateFile } from './lib/state-write-guard.ts';

// Usage: bun run scripts/initiative-claim.ts --initiative <id> --milestone <id> [--campaign-dir <dir>] [--user <login>] [--release]
// Claims one milestone's issues just in time (ADR-085 § Claim timing): re-checks each, labels the survivors
// `in-progress:initiative`, logs each drop and prints one JSON line `{initiative, milestone, claimed, dropped,
// unsynced, reuse}`. `--release` removes the label from the milestone's entries and writes nothing.
// Exit 0 on success, 2 on a usage error, 1 on an ineligible milestone, a forge or `ls-remote` failure or a refused write.
const USAGE = 'usage: initiative-claim.ts --initiative <id> --milestone <id> [--campaign-dir <dir>] [--user <login>] [--release]';

type Deps = { adapter?: ForgeAdapter; remoteBranches?: () => Promise<string[]> };

async function lsRemoteHeads(): Promise<string[]> {
  const r = spawnSync('git', ['ls-remote', '--heads', 'origin'], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ls-remote --heads origin failed: ${r.stderr.trim() || r.error?.message}`);
  return r.stdout.split('\n').map((l) => l.split('\trefs/heads/')[1]).filter(Boolean);
}

/** Runs one claim or release and returns the line to print; `deps` replace the forge and the remote probe, for a test. */
export async function runInitiativeClaim(argv: string[], deps: Deps = {}): Promise<Record<string, unknown>> {
  const flags = parseFlags(argv);
  const unknown = unknownFlagKeys(flags, ['initiative', 'milestone', 'campaign-dir', 'user', 'release']);
  if (unknown.length) throw new UsageError(`unknown flag(s): ${unknown.map((k) => `--${k}`).join(', ')}`);
  for (const key of ['initiative', 'milestone', 'user'] as const) if (flags[key] === true) throw new UsageError(`--${key} needs a value`);
  const { initiative, milestone } = flags;
  if (typeof initiative !== 'string' || typeof milestone !== 'string') throw new UsageError('--initiative and --milestone are required');

  const campaignDir = resolveCampaignDir(flags['campaign-dir']);
  const queuePath = path.join(campaignDir, 'queue.json');
  const queue = readJsonFile(queuePath, queuePath) as QueueJson;
  const ini = queue.initiatives?.[initiative];
  const m = ini?.milestones.find((x) => x.id === milestone);
  if (!ini || !m) throw new UsageError(`unknown initiative or milestone: ${initiative} ${milestone}`);

  const { config, configPath } = loadClaimConfig(campaignDir);
  const adapter = claimAdapter(campaignDir, config, configPath, 'written', deps.adapter);
  if (flags.release === true) {
    const released: number[] = [];
    for (const [n, e] of Object.entries(queue.issues ?? {})) {
      if (e.initiative !== initiative || e.milestone_id !== milestone) continue;
      await adapter.release(Number(n), INITIATIVE_LANE);
      released.push(Number(n));
    }
    return { initiative, milestone, released };
  }

  const user = typeof flags.user === 'string' ? flags.user : await adapter.viewerLogin();
  const args = { issues: queue.issues ?? {}, initiatives: queue.initiatives ?? {}, initiative, milestone };
  // The initiative lane is its own label, but the host campaign's lanes are not a peer's claim.
  const hostLanes = [...ownLanes(readLaneConfig(config).lane)];
  const claim = (i: number, l: string, u: string, own: readonly string[] = []) => adapter.claim(i, l, u, { leaseHours: DEFAULT_CLAIM_LEASE_HOURS, guard: { ownLanes: own } });
  const outcome = await claimMilestone({ claim, ownLanes: hostLanes, remoteBranches: deps.remoteBranches ?? lsRemoteHeads }, { ...args, user });
  const at = new Date().toISOString();
  const next = { ...queue, refreshed_at: at, ...applyClaim(args, outcome, at) };
  const result = installStateFile({ livePath: queuePath, archiveDir: path.join(campaignDir, 'archive'), content: `${JSON.stringify(next, null, 2)}\n`, entityKey: 'issues' });
  if (!result.ok) throw new Error(`queue write refused: ${result.reason}; claimed ${JSON.stringify(outcome.claimed)}`);
  const reuse = Object.fromEntries(outcome.claimed.map((n) => [String(n), reusableArtifacts(campaignDir, n)]));
  return { initiative, milestone, ...outcome, reuse };
}

if (import.meta.main) {
  await runClaimCli('initiative-claim', USAGE, async () => {
    console.log(JSON.stringify(await runInitiativeClaim(process.argv.slice(2))));
  });
}
