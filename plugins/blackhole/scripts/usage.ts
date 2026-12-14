import * as fs from 'fs';
import * as path from 'path';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { readJsonFile } from './lib/fs.ts';
import { HOST_CHOICES_LIST, HOST_CHOICES_PIPE, isConfiguredHost, type Host } from './lib/run-context.ts';
import { resolveHost, usageSourceFor } from './lib/usage-source.ts';
import { usageHistoryPathFor } from './lib/usage-history.ts';

// Usage: bun run scripts/usage.ts [--usage <file>] [--cache <path>] [--host claude|cursor|antigravity|grokbot|unharnessed|pi|generic]
//        [--group <name>] [--config <path>] [--now <epoch s>]
// Prints one normalized usage reading as a single JSON line (usage-source.ts § UsageReport):
// plan, windows[] (five_hour, seven_day, per-model weekly), extra_usage, source, provider,
// read_at, reason. `--usage` is a FILE PATH here (usage-budget.ts --usage takes inline JSON): the
// agent writes the host's usage tool output there. Provider order: that file, the statusline
// rate-limit cache, the probe-written cache; the first usable reading wins. Exit 0 on every
// reading, including source `none` (a one-line reason also goes to stderr); exit 2 on bad usage,
// an unreadable or malformed `--usage` file, or an invalid config.
const USAGE = `usage: usage.ts [--usage <file>] [--cache <path>] [--host ${HOST_CHOICES_PIPE}] [--group <name>] [--config <path>] [--now <epoch s>]`;
const fail = (message: string): never => {
  console.error(`usage: ${message}\n${USAGE}`);
  process.exit(2);
};

const main = (): void => {
  const flags = parseFlags(process.argv.slice(2));
  const unknown = unknownFlagKeys(flags, ['usage', 'cache', 'host', 'group', 'config', 'now']);
  if (unknown.length) fail(`unknown flag(s): ${unknown.map((k) => `--${k}`).join(', ')}`);
  const now = flags.now === undefined ? Math.floor(Date.now() / 1000) : Number(flags.now);
  if (typeof flags.now === 'boolean' || !Number.isInteger(now) || now < 0) fail('--now must be a non-negative integer');
  if (flags.host !== undefined && !isConfiguredHost(flags.host)) fail(`--host must be ${HOST_CHOICES_LIST}`);
  for (const key of ['usage', 'cache', 'group', 'config'] as const) if (flags[key] === true) fail(`--${key} needs a value`);
  if (typeof flags.group === 'string' && !flags.group.trim()) fail('--group needs a value');

  const configPath = typeof flags.config === 'string' ? flags.config : '.blackhole/config.json';
  const host: Host = (flags.host as Host | undefined) ?? resolveHost(path.dirname(configPath), process.env);
  try {
    const config = fs.existsSync(configPath) ? (readJsonFile(configPath, configPath) as Record<string, unknown>) : {};
    const source = usageSourceFor(host, config, {
      cachePath: typeof flags.cache === 'string' ? flags.cache : undefined,
      usageFile: typeof flags.usage === 'string' ? flags.usage : undefined,
      agyGroup: typeof flags.group === 'string' ? flags.group : undefined,
      historyPath: usageHistoryPathFor(configPath),
    });
    const report = source.report(now);
    if (report.source === 'none') console.error(`usage: ${report.reason}`);
    console.log(JSON.stringify(report));
  } catch (error) {
    // A broken --usage hand-off (UsageFileError) and an invalid config are both usage errors.
    fail(error instanceof Error ? error.message : String(error));
  }
};

if (import.meta.main) main();
