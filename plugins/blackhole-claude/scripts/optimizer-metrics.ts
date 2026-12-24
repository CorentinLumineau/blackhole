#!/usr/bin/env bun
import * as fs from 'fs';
import * as path from 'path';
import { readAgentWait } from './lib/agent-wait.ts';
import { flagValues, parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { assertBoundary, campaignConfig } from './lib/boundary.ts';
import type { QueueJson } from './lib/campaign-status/types.ts';
import { readCiMode } from './lib/ci-watch.ts';
import { DECISIONS_LOG, readDecisionEvents } from './lib/decision-events.ts';
import { readJsonFile } from './lib/fs.ts';
import { formatMetrics, optimizerMetrics, type OptimizerMetrics } from './lib/optimizer-metrics.ts';
import { resolveUsageBudget } from './lib/usage-budget.ts';
import { readUsageHistory, USAGE_HISTORY_FILE } from './lib/usage-history.ts';

// Backlog clearance, weekly budget left unused at its reset, CI wait and rework of each campaign directory
// (`optimizer.md` § Metrics). Read-only and offline. Exit 0; 1 when a campaign cannot be read (the others still print); 2 on
// bad usage or campaigns the data boundary keeps apart.
const USAGE = 'usage: bun run scripts/optimizer-metrics.ts [--campaign-dir <dir>]... [--days <n>] [--now <iso>] [--json]';
const DEFAULT_DAYS = 7;

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

function readMetrics(dir: string, days: number, nowMs: number): { repo: string } & OptimizerMetrics {
  const config = campaignConfig(dir);
  const queuePath = path.join(dir, 'queue.json');
  return {
    repo: typeof config.repo === 'string' ? config.repo : path.basename(path.dirname(dir)),
    ...optimizerMetrics({
      queue: readJsonFile(queuePath, queuePath) as QueueJson,
      events: fs.existsSync(path.join(dir, DECISIONS_LOG)) ? readDecisionEvents(dir) : null,
      history: readUsageHistory(path.join(dir, USAGE_HISTORY_FILE)),
      waits: readAgentWait(dir) ?? [],
      target: resolveUsageBudget(config).weekly.target_at_reset,
      asyncCi: readCiMode(config) === 'async',
      days,
      nowMs,
    }),
  };
}

export function main(argv: string[]): number {
  const flags = parseFlags(argv);
  const unknown = unknownFlagKeys(flags, ['campaign-dir', 'days', 'now', 'json']);
  const days = flags.days === undefined ? DEFAULT_DAYS : Number(flags.days);
  const nowMs = flags.now === undefined ? Date.now() : Date.parse(String(flags.now));
  if (unknown.length || flags['campaign-dir'] === true || flags.days === true || !Number.isInteger(days) || days < 1 || Number.isNaN(nowMs) || (flags.json !== undefined && flags.json !== true)) {
    console.error(`optimizer-metrics: ${unknown.length ? `unknown flag(s): ${unknown.map((k) => `--${k}`).join(', ')}` : 'bad flag value'}\n${USAGE}`);
    return 2;
  }
  const given = flagValues(argv, 'campaign-dir');
  const dirs = (given.length ? given : ['.blackhole']).map((d) => path.resolve(d));
  try {
    assertBoundary(dirs);
  } catch (error) {
    console.error(`optimizer-metrics: ${messageOf(error)}`);
    return 2;
  }
  const rows: ReturnType<typeof readMetrics>[] = [];
  let failed = false;
  for (const dir of dirs) {
    try {
      rows.push(readMetrics(dir, days, nowMs));
    } catch (error) {
      console.error(`optimizer-metrics: ${messageOf(error)}`);
      failed = true;
    }
  }
  console.log(flags.json === true ? JSON.stringify(rows, null, 2) : rows.map((r) => formatMetrics(r.repo, r)).join('\n\n'));
  return failed ? 1 : 0;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
