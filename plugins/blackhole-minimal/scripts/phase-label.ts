import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { claimAdapter, loadClaimConfig, resolveCampaignDir, runClaimCli, UsageError } from './lib/claim-cli.ts';
import {
  formatStateMarker,
  LIFECYCLE_PHASES,
  STATE_MARKER_PREFIX,
  type ClearPhaseResult,
  type LifecyclePhase,
  type PhaseResult,
  type PhaseTarget,
} from './lib/forge-adapter/phase.ts';
import type { ForgeAdapter } from './lib/forge-adapter/types.ts';
import { readLaneConfig } from './lib/lane.ts';

// Usage: bun run scripts/phase-label.ts (--set <handle|plan|implement|review|loop> | --clear)
//        --issue <N> [--pr <P>] [--wave <W>] [--run-id <id>] [--lane <name>] [--at <ISO8601>] [--campaign-dir <dir>]
// Sets/swaps or clears mutually exclusive `phase:*` labels on the issue (and optional PR), and
// optionally updates the single in-place wave status comment (`<!-- blackhole:state ... -->`).
// Label write failures are non-fatal: they are emitted in `warnings` (`ok: false`) and exit 0 so
// a rate-limited or transient forge write never blocks a campaign wave. Exit 2 on bad usage.
const USAGE =
  'usage: phase-label.ts (--set <handle|plan|implement|review|loop> | --clear) --issue <N> [--pr <P>] [--wave <W>] [--run-id <id>] [--lane <name>] [--at <ISO8601>] [--campaign-dir <dir>]';

export { UsageError };

const KNOWN_KEYS = ['set', 'clear', 'issue', 'pr', 'wave', 'run-id', 'lane', 'at', 'campaign-dir'];

const parsePositiveInt = (raw: string | boolean | undefined, flag: string): number | null => {
  if (raw === undefined) return null;
  const n = typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isInteger(n) || n <= 0) throw new UsageError(`--${flag} needs a positive integer`);
  return n;
};

export type PhaseLabelReport = {
  ok: boolean;
  mode: 'set' | 'clear';
  results: Array<{ target: PhaseTarget; result: PhaseResult | ClearPhaseResult }>;
  comment?: 'created' | 'updated' | 'skipped';
  warnings: string[];
};

/** Executes one phase-label update or clear pass; forge write errors land in `warnings`. */
export async function runPhaseLabel(
  argv: string[],
  opts: { adapter?: ForgeAdapter } = {},
): Promise<PhaseLabelReport> {
  const flags = parseFlags(argv);
  const unknown = unknownFlagKeys(flags, KNOWN_KEYS);
  if (unknown.length) throw new UsageError(`unknown flag(s): ${unknown.map((k) => `--${k}`).join(', ')}`);

  for (const key of ['set', 'issue', 'pr', 'wave', 'run-id', 'lane', 'at', 'campaign-dir'] as const) {
    if (flags[key] === true) throw new UsageError(`--${key} needs a value`);
  }

  const isClear = flags.clear === true;
  const setVal = typeof flags.set === 'string' ? flags.set : null;
  if (isClear === (setVal !== null)) throw new UsageError('give exactly one of --set or --clear');
  if (setVal !== null && !LIFECYCLE_PHASES.includes(setVal as LifecyclePhase)) {
    throw new UsageError(`--set must be one of ${LIFECYCLE_PHASES.join(', ')}`);
  }

  const issue = parsePositiveInt(flags.issue, 'issue');
  if (issue === null) throw new UsageError('--issue is required');
  const pr = parsePositiveInt(flags.pr, 'pr');
  const wave = flags.wave !== undefined ? parsePositiveInt(flags.wave, 'wave') : null;

  const campaignDir = resolveCampaignDir(flags['campaign-dir']);
  const { config, configPath } = loadClaimConfig(campaignDir);
  const adapter = claimAdapter(campaignDir, config, configPath, 'written', opts.adapter);

  const targets: PhaseTarget[] = [{ type: 'issue', number: issue }];
  if (pr !== null) targets.push({ type: 'pr', number: pr });

  const results: PhaseLabelReport['results'] = [];
  const warnings: string[] = [];

  for (const target of targets) {
    try {
      const result = isClear
        ? await adapter.clearPhase(target)
        : await adapter.setPhase(target, setVal as LifecyclePhase);
      if (result.removeErrors.length > 0) {
        warnings.push(`${target.type} #${target.number}: partial phase cleanup (${result.removeErrors.join('; ')})`);
      }
      results.push({ target, result });
    } catch (error) {
      warnings.push(
        `${target.type} #${target.number}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  let comment: PhaseLabelReport['comment'];
  if (!isClear && wave !== null) {
    const lane =
      typeof flags.lane === 'string'
        ? flags.lane
        : readLaneConfig(config as { catchup?: unknown }).lane ?? 'blackhole';
    const run = typeof flags['run-id'] === 'string' ? flags['run-id'] : 'campaign';
    const at = typeof flags.at === 'string' ? flags.at : new Date().toISOString();
    const phase = setVal as LifecyclePhase;
    const marker = formatStateMarker({ wave, run, phase, lane, at });
    const body = `Blackhole status: **phase:${phase}** (wave ${wave}, lane \`${lane}\`).\n\n${marker}`;
    try {
      comment = await adapter.upsertStateComment(issue, STATE_MARKER_PREFIX, body);
    } catch (error) {
      warnings.push(`issue #${issue} state comment: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  return {
    ok: warnings.length === 0,
    mode: isClear ? 'clear' : 'set',
    results,
    ...(comment ? { comment } : {}),
    warnings,
  };
}

const main = (): Promise<void> =>
  runClaimCli('phase-label', USAGE, async () => {
    const report = await runPhaseLabel(process.argv.slice(2));
    for (const w of report.warnings) console.error(`phase-label WARN: ${w}`);
    console.log(JSON.stringify(report));
  });

if (import.meta.main) await main();
