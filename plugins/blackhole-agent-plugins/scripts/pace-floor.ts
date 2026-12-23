import * as fs from 'fs';
import * as path from 'path';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { applyOverrides, readPacing, resolveCatchup } from './lib/catchup.ts';
import { readJsonFile } from './lib/fs.ts';
import { PUBLIC_SCHEMA_VERSIONS, UNSUPPORTED_HOST_EXIT } from './lib/public-commands.ts';
import { HOST_CHOICES_LIST, HOST_CHOICES_PIPE, isConfiguredHost, type Host } from './lib/run-context.ts';
import { resolveHost, usageSourceFor } from './lib/usage-source.ts';
import { usageHistoryPathFor } from './lib/usage-history.ts';

// Usage: bun run scripts/pace-floor.ts [--usage <file>] [--cache <path>] [--host claude|cursor|antigravity|grokbot|unharnessed|pi|generic]
//        [--group <name>] [--config <path>] [--now <epoch s>] [--weekly-target <pct>] [--five-hour-target <pct>]
// Prints the catchup pace floor (ADR-054 C1) as one JSON line: status (ok | unreadable | no-weekly),
// floor_pct (null unless ok), elapsed_h, target_pct, shortfall_pct, used_pct, resets_at, plan, source, reason,
// and the five-hour line (five_hour_pct, five_hour_line_pct, five_hour_target_pct, five_hour_gap_pct), all null
// when the reading has no five_hour window. `--weekly-target` / `--five-hour-target` override the targets of
// this call only; nothing is stored.
// The reading comes from the same provider chain as usage.ts (`--usage` is a FILE PATH); the
// weekly target comes from the `catchup` config block. Exit 0 on every status, 2 on bad usage, a broken
// `--usage` file or an invalid config, UNSUPPORTED_HOST_EXIT on an unknown `--host`.
const USAGE = `usage: pace-floor.ts [--usage <file>] [--cache <path>] [--host ${HOST_CHOICES_PIPE}] [--group <name>] [--config <path>] [--now <epoch s>] [--weekly-target <pct>] [--five-hour-target <pct>]`;
const fail = (message: string, code = 2): never => {
  console.error(`pace-floor: ${message}\n${USAGE}`);
  process.exit(code);
};

const main = (): void => {
  const flags = parseFlags(process.argv.slice(2));
  const unknown = unknownFlagKeys(flags, ['usage', 'cache', 'host', 'group', 'config', 'now', 'weekly-target', 'five-hour-target']);
  if (unknown.length) fail(`unknown flag(s): ${unknown.map((k) => `--${k}`).join(', ')}`);
  const now = flags.now === undefined ? Math.floor(Date.now() / 1000) : Number(flags.now);
  if (typeof flags.now === 'boolean' || !Number.isInteger(now) || now < 0) fail('--now must be a non-negative integer');
  if (flags.host !== undefined && !isConfiguredHost(flags.host)) fail(`--host must be ${HOST_CHOICES_LIST}`, UNSUPPORTED_HOST_EXIT);
  for (const key of ['usage', 'cache', 'group', 'config', 'weekly-target', 'five-hour-target'] as const) if (flags[key] === true) fail(`--${key} needs a value`);
  if (typeof flags.group === 'string' && !flags.group.trim()) fail('--group needs a value');

  const configPath = typeof flags.config === 'string' ? flags.config : '.blackhole/config.json';
  const host: Host = (flags.host as Host | undefined) ?? resolveHost(path.dirname(configPath), process.env);
  try {
    const config = fs.existsSync(configPath) ? (readJsonFile(configPath, configPath) as Record<string, unknown>) : {};
    const preset = applyOverrides(resolveCatchup(config), {
      weekly_target_pct: typeof flags['weekly-target'] === 'string' ? Number(flags['weekly-target']) : undefined,
      five_hour_target_pct: typeof flags['five-hour-target'] === 'string' ? Number(flags['five-hour-target']) : undefined,
    });
    const report = usageSourceFor(host, config, {
      cachePath: typeof flags.cache === 'string' ? flags.cache : undefined,
      usageFile: typeof flags.usage === 'string' ? flags.usage : undefined,
      agyGroup: typeof flags.group === 'string' ? flags.group : undefined,
      historyPath: usageHistoryPathFor(configPath),
    }).report(now);
    const pacing = readPacing(report, preset, now);
    if (pacing.reason) console.error(`pace-floor: ${pacing.status}: ${pacing.reason}`);
    console.log(
      JSON.stringify({
        schema_version: PUBLIC_SCHEMA_VERSIONS['pace-floor'],
        status: pacing.status,
        floor_pct: pacing.floor_pct,
        elapsed_h: pacing.elapsed_h,
        target_pct: pacing.target_pct,
        shortfall_pct: pacing.shortfall_pct,
        used_pct: pacing.used_pct,
        five_hour_pct: pacing.five_hour_pct,
        five_hour_line_pct: pacing.five_hour_line_pct,
        five_hour_target_pct: pacing.five_hour_target_pct,
        five_hour_gap_pct: pacing.five_hour_gap_pct,
        resets_at: pacing.resets_at,
        plan: pacing.plan,
        source: report.source,
        reason: pacing.reason,
      }),
    );
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
};

if (import.meta.main) main();
