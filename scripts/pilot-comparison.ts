import * as fs from 'fs';
import * as path from 'path';
import { booleanFlag, parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { adapterForCampaign } from './lib/forge-adapter/for-campaign.ts';
import type { ForgeAdapter } from './lib/forge-adapter/types.ts';
import { readJsonFile } from './lib/fs.ts';
import { MERGED_PR_LIMIT } from './lib/campaign-status/forge.ts';
import { buildComparison, pilotFactsFromForge, renderComparison, scopePrs, type PilotInput, type PilotPrFact, type PilotScope } from './lib/pilot-comparison.ts';

// Usage: bun run scripts/pilot-comparison.ts [--prs <file>] [--campaign-dir <dir>] [--queue <path>] [--ledger <path>] [--initiative <slug>] [--since <ISO>] [--until <ISO>] [--read-cap <n>] [--json]
// Read-only: prints initiative-milestone PRs against singleton PRs; exit 0, 1 on a missing input or a failed forge read, 2 on bad usage.
// --initiative <slug> treats merged PRs from heads `[<lane>/]<slug>-m<N>` (or queue entries with that initiative) as the pilot and compares them with singletons merged in the same window; --since/--until bound mergedAt, and the window defaults to the pilot's first..last merge. The forge adapter cannot filter by date, so the window is applied client-side over the newest --read-cap PRs (default 300), before any per-PR read; a full listing that does not reach the window start exits 1.
// Without --prs the merged PRs are read through the forge adapter of `<campaign-dir>/config.json`; lines and files come from each PR's view (n/a where the backend reports none) and CI reds from its checks.
const usage = 'usage: pilot-comparison.ts [--prs <file>] [--campaign-dir <dir>] [--queue <path>] [--ledger <path>] [--initiative <slug>] [--since <ISO>] [--until <ISO>] [--read-cap <n>] [--json]';
const VALUE_FLAGS = ['prs', 'queue', 'ledger', 'campaign-dir', 'initiative', 'since', 'until', 'read-cap'] as const;
const KNOWN_FLAGS = [...VALUE_FLAGS, 'json'] as const;

export type ForgeModeOptions = { adapter?: ForgeAdapter; queue?: string; ledger?: string; json?: boolean; scope?: PilotScope; readCap?: number };

const render = (input: PilotInput, json: boolean | undefined): string => {
  const table = buildComparison(input);
  return json === true ? JSON.stringify(table, null, 2) : renderComparison(table);
};

const readInputs = (queuePath: string, ledgerPath: string): Pick<PilotInput, 'queue' | 'ledger'> => {
  for (const [name, file] of [['queue', queuePath], ['ledger', ledgerPath]]) if (!fs.existsSync(file)) throw new Error(`${name} not found: ${file}`);
  return {
    queue: readJsonFile(queuePath, queuePath) as PilotInput['queue'],
    ledger: readJsonFile(ledgerPath, ledgerPath) as PilotInput['ledger'],
  };
};

/** The comparison table for the merged PRs of `<campaignDir>/config.json`'s repo, read through the forge adapter; writes nothing. Throws on a missing config, repo or input. */
export async function runForgeMode(campaignDir: string, opts: ForgeModeOptions = {}): Promise<string> {
  const configPath = path.join(campaignDir, 'config.json');
  if (!fs.existsSync(configPath)) throw new Error(`config not found: ${configPath}`);
  const config = readJsonFile(configPath, configPath) as { repo?: unknown; forge?: string };
  if (typeof config.repo !== 'string' || config.repo === '') throw new Error(`${configPath} has no repo`);
  const inputs = readInputs(opts.queue ?? path.join(campaignDir, 'queue.json'), opts.ledger ?? path.join(campaignDir, 'findings-ledger.json'));
  const adapter =
    opts.adapter ?? adapterForCampaign(campaignDir, { repo: config.repo, forge: config.forge }, { strict: true });
  const readCap = opts.readCap ?? MERGED_PR_LIMIT;
  const scope = opts.scope === undefined ? undefined : { ...opts.scope, readCap };
  const prs = await pilotFactsFromForge(
    adapter,
    readCap,
    (failed, merged) => process.stderr.write(`pilot-comparison: ${failed}/${merged} merged-PR reads failed; lines, files and CI reds sum only the PRs that were read\n`),
    (listed, truncated) => scopePrs(listed, inputs.queue, scope, truncated).prs,
  );
  return render({ prs, ...inputs, ...(scope === undefined ? {} : { scope }) }, opts.json);
}

async function main(): Promise<void> {
  const flags = parseFlags(process.argv.slice(2));
  const fail = (message: string, code: number): never => {
    console.error(`pilot-comparison: ${message}${code === 2 ? `\n${usage}` : ''}`);
    return process.exit(code);
  };
  const unknown = unknownFlagKeys(flags, [...KNOWN_FLAGS]);
  if (unknown.length > 0) fail(`unknown flag(s): ${unknown.map((k) => `--${k}`).join(', ')}`, 2);
  for (const key of VALUE_FLAGS) {
    const value = flags[key];
    if (value !== undefined && (typeof value !== 'string' || !value.trim())) fail(`--${key} requires a value`, 2);
  }
  const campaignDir = typeof flags['campaign-dir'] === 'string' ? flags['campaign-dir'] : '.blackhole';
  const queue = typeof flags.queue === 'string' ? flags.queue : path.join(campaignDir, 'queue.json');
  const ledger = typeof flags.ledger === 'string' ? flags.ledger : path.join(campaignDir, 'findings-ledger.json');
  const json = booleanFlag(flags, 'json', (message) => fail(message, 2));
  for (const key of ['since', 'until']) if (typeof flags[key] === 'string' && Number.isNaN(Date.parse(flags[key]))) fail(`--${key} is not an ISO date: ${flags[key]}`, 2);
  const readCap = typeof flags['read-cap'] === 'string' ? Number(flags['read-cap']) : undefined;
  if (readCap !== undefined && !(Number.isInteger(readCap) && readCap > 0)) fail(`--read-cap must be a positive integer: ${flags['read-cap']}`, 2);
  const scope: PilotScope | undefined =
    typeof flags.initiative === 'string' || typeof flags.since === 'string' || typeof flags.until === 'string'
      ? {
          ...(typeof flags.initiative === 'string' ? { initiative: flags.initiative } : {}),
          ...(typeof flags.since === 'string' ? { since: flags.since } : {}),
          ...(typeof flags.until === 'string' ? { until: flags.until } : {}),
        }
      : undefined;
  if (typeof flags.prs !== 'string') {
    console.log(await runForgeMode(campaignDir, { queue, ledger, json, scope, readCap }));
    return;
  }
  for (const [name, file] of [['prs', flags.prs], ['queue', queue], ['ledger', ledger]]) if (!fs.existsSync(file)) fail(`${name} not found: ${file}`, 1);
  const prs = readJsonFile(flags.prs, flags.prs) as PilotPrFact[];
  console.log(render({ prs, ...readInputs(queue, ledger), ...(scope === undefined ? {} : { scope }) }, json));
}

if (import.meta.main) {
  main().catch((error) => {
    console.error(`pilot-comparison: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}
