#!/usr/bin/env bun
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { guardForge } from './lib/boundary.ts';
import { readJsonFile } from './lib/fs.ts';
import { LANE_NAME, readLaneConfig } from './lib/lane.ts';
import { defaultGit } from './lib/merged-branch-cleanup.ts';
import { resolveTargetBranch } from './lib/plan-base.ts';
import { pushRecovered } from './lib/recovered-push.ts';

// Pushes the commits a stopped worker left on its issue's own branch (recovery-protocol.md §2). Never forces, never pushes a tag.

const USAGE =
  'Usage: bun run scripts/push-recovered.ts --issue <n> --worktree <abs path> --campaign-dir <abs .blackhole> --worker-stopped [--lane <lane>]\n' +
  '  --worker-stopped: the caller has seen the worker end; without it nothing is pushed\n' +
  'Prints {outcome, branch, sha, commits}, with `reason` and `later` when the worktree moved on during the push, or {outcome: "refused", reason, branch, detail?}.\n' +
  'Exit 0 pushed or nothing to push, 1 refused or moved on (keep the worktree and park the issue), 2 usage';

const secretScan = (cwd: string, base: string, head: string): { code: number; output: string } => {
  const r = spawnSync('sh', [path.join(import.meta.dir, 'gitleaks-scan.sh'), base, head], { cwd, encoding: 'utf-8', timeout: 300_000 });
  return { code: r.status ?? -1, output: `${r.stdout ?? ''}${r.stderr ?? ''}${r.error?.message ?? ''}` };
};

const main = (): number => {
  const flags = parseFlags(process.argv.slice(2));
  const { issue, worktree, lane } = flags;
  const campaignDir = flags['campaign-dir'];
  if (
    unknownFlagKeys(flags, ['issue', 'worktree', 'campaign-dir', 'worker-stopped', 'lane']).length ||
    typeof issue !== 'string' || !/^[1-9]\d*$/.test(issue) ||
    typeof worktree !== 'string' || !path.isAbsolute(worktree) ||
    typeof campaignDir !== 'string' || !path.isAbsolute(campaignDir) ||
    flags['worker-stopped'] !== true ||
    (lane !== undefined && (typeof lane !== 'string' || !LANE_NAME.test(lane)))
  ) {
    console.error(USAGE);
    return 2;
  }
  const configFile = path.join(campaignDir, 'config.json');
  const config = (fs.existsSync(configFile) ? readJsonFile(configFile, configFile) : {}) as { catchup?: unknown };
  try {
    guardForge(campaignDir, config as Record<string, unknown>, process.env, { checkout: worktree });
  } catch (error) {
    console.error(`push-recovered: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
  const result = pushRecovered({
    repoRoot: path.dirname(campaignDir),
    worktree,
    issue: Number(issue),
    lane: lane ?? readLaneConfig(config).lane,
    targetBranch: resolveTargetBranch(campaignDir),
    git: defaultGit,
    scan: secretScan,
  });
  console.log(JSON.stringify(result));
  return result.outcome === 'refused' || result.outcome === 'pushed-behind' ? 1 : 0;
};

if (import.meta.main) process.exit(main());
