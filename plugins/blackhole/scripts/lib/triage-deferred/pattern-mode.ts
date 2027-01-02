import * as path from 'path';
import { readJsonFile } from '../fs.ts';
import { isManualTriage } from '../worker-json/constants.ts';
import { booleanFlag, parseFlags, unknownFlagKeys, type Flags } from '../argv-flags.ts';
import { promoteFindings, tagPattern, type PromotionAdapter } from '../finding-promotion.ts';
import { adapterForCampaign } from '../forge-adapter/for-campaign.ts';
import { createForgeAdapter } from '../forge-adapter/index.ts';
import type { ForgeAdapterConfig } from '../forge-adapter/types.ts';
import { manualTriageBatch, type LedgerFinding } from './classify.ts';

// `--manual-batch`, `--tag-pattern <slug> --ids <a>,<b>` and `--promote` (lib/finding-promotion.ts) take an absolute
// `--ledger`: this script's default ledger sits in its own checkout, and the playbooks run it from
// the plugin root. The repository and forge of `--promote` likewise come from the campaign that
// holds the ledger, never from the working directory, or a consumer's findings would be filed on
// the plugin's repository. A token that no flag takes is refused, so a misspelt `--dry-run` cannot file.
export const PATTERN_FLAGS = ['tag-pattern', 'ids', 'promote', 'manual-batch'];

export const USAGE = [
  'Usage: bun run scripts/triage-deferred-findings.ts [--dry-run] [--offline] [--ledger <path>] [--queue <path>]',
  '       bun run scripts/triage-deferred-findings.ts --tag-pattern <slug> --ids <id>,<id> --ledger <abs path>',
  '       bun run scripts/triage-deferred-findings.ts --promote [--dry-run] --ledger <abs path>',
  '       bun run scripts/triage-deferred-findings.ts --manual-batch <count> --ledger <abs path>',
].join('\n');

/**
 * Tokens that are neither a flag nor the value of one: `-dry-run`, `manual-batch 5`, or a bare
 * `--` delimiter and every token following it (`parseFlags` stops at `--`, so ignoring it would
 * silently drop trailing safety flags like `--dry-run` or `--offline`).
 */
export const strayArguments = (argv: string[]): string[] => {
  const stray: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!;
    if (token === '--') {
      stray.push(...argv.slice(i));
      break;
    }
    if (!token.startsWith('--') && !argv[i - 1]?.startsWith('--')) {
      stray.push(token);
    }
  }
  return stray;
};

type ParsedPatternArgs = { flags: Flags; ledgerPath: string; dryRun: boolean };

const parsePatternArgs = (argv: string[]): ParsedPatternArgs => {
  const flags = parseFlags(argv);
  const unknown = unknownFlagKeys(flags, [...PATTERN_FLAGS, 'ledger', 'dry-run']);
  if (unknown.length) throw new Error(`unknown flag(s): ${unknown.map((k) => `--${k}`).join(', ')}`);
  const stray = strayArguments(argv);
  if ('promote' in flags && flags.promote !== true) stray.push(flags.promote);
  if (stray.length) throw new Error(`unexpected argument(s): ${stray.join(', ')}`);
  const ledgerPath = flags.ledger;
  if (typeof ledgerPath !== 'string' || !path.isAbsolute(ledgerPath)) throw new Error('--ledger <absolute path> is required');
  return { flags, ledgerPath, dryRun: booleanFlag(flags, 'dry-run') };
};

export const runManualBatch = (flags: Flags, ledgerPath: string, dryRun: boolean): number => {
  const hasConflict = ['promote', 'tag-pattern', 'ids'].some((k) => k in flags) || dryRun;
  if (hasConflict) throw new Error('--manual-batch takes only --ledger');
  const count = typeof flags['manual-batch'] === 'string' ? Number(flags['manual-batch']) : NaN;
  if (!Number.isInteger(count) || count < 1) throw new Error('--manual-batch needs a count of 1 or more');
  const all = (readJsonFile(ledgerPath, ledgerPath) as { findings?: LedgerFinding[] }).findings ?? [];
  const rows = manualTriageBatch(all, count).map(({ id, severity, vcode, file, line, summary, issue_ref, pr_ref, deferred_to_issue }) => ({
    id, severity, vcode, file, line, summary, issue_ref, pr_ref, deferred_to_issue,
  }));
  console.log(JSON.stringify({ parked: all.filter(isManualTriage).length, rows }, null, 2));
  return 0;
};

export const runTagPattern = (flags: Flags, ledgerPath: string, dryRun: boolean): number => {
  if ('promote' in flags || dryRun) throw new Error('--tag-pattern takes only --ids and --ledger');
  const { 'tag-pattern': slug, ids } = flags;
  if (typeof slug !== 'string' || typeof ids !== 'string') throw new Error('--tag-pattern <slug> and --ids <a>,<b> go together');
  const list = ids.split(',').map((id) => id.trim()).filter(Boolean);
  tagPattern(ledgerPath, list, slug);
  console.log(`Tagged ${list.join(', ')} as ${slug}.`);
  return 0;
};

type PromotionReport = {
  due: string[];
  filed: { pattern: string; number: number }[];
  reused: { pattern: string; number: number }[];
};

const printPromotionReport = (result: PromotionReport, scopeMilestone: string | undefined, dryRun: boolean): void => {
  if (result.due.length === 0) console.log('No pattern is due for promotion.');
  else if (dryRun) console.log(`Due (dry run): ${result.due.join(', ')}`);
  for (const { pattern, number } of result.reused) console.log(`Promotion of ${pattern} reuses #${number}.`);
  for (const { pattern, number } of result.filed) console.log(`Filed #${number} to promote ${pattern}.`);
  if (!scopeMilestone) return;
  // A reused issue too: the run that filed it may have died before this line.
  for (const { number } of [...result.filed, ...result.reused]) {
    console.log(`Set milestone ${scopeMilestone} on #${number}.`);
  }
};

export const runPromote = async (
  ledgerPath: string,
  dryRun: boolean,
  createAdapter: (target: ForgeAdapterConfig) => PromotionAdapter = createForgeAdapter,
): Promise<number> => {
  const campaignDir = path.dirname(ledgerPath);
  const configPath = path.join(campaignDir, 'config.json');
  const config = readJsonFile(configPath, configPath) as { repo?: string; forge?: string; scope_milestone?: string };
  if (typeof config.repo !== 'string' || config.repo === '') throw new Error(`${configPath} has no repo`);
  const adapter = adapterForCampaign(
    campaignDir,
    { repo: config.repo, forge: config.forge },
    { strict: true, createAdapter },
  );

  const result = await promoteFindings({ ledgerPath, adapter, config, dryRun });
  printPromotionReport(result, config.scope_milestone, dryRun);
  return 0;
};

export async function runPatternMode(
  argv: string[],
  createAdapter: (target: ForgeAdapterConfig) => PromotionAdapter = createForgeAdapter,
): Promise<number> {
  try {
    const { flags, ledgerPath, dryRun } = parsePatternArgs(argv);
    if ('manual-batch' in flags) return runManualBatch(flags, ledgerPath, dryRun);
    if ('tag-pattern' in flags || 'ids' in flags) return runTagPattern(flags, ledgerPath, dryRun);
    return await runPromote(ledgerPath, dryRun, createAdapter);
  } catch (error) {
    console.error(`${error instanceof Error ? error.message : String(error)}\n${USAGE}`);
    return 1;
  }
}
