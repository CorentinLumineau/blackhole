// Usage: campaign-status.ts [--campaign-dir <dir>] [--no-gh] [--include-security-text]
//   config-summary [--campaign-dir <dir>]  print the resolved campaign config
//   --json   StatusReport JSON on stdout
//   --html [--out <path>]   self-contained page
//   --data <dir>   row files for the data dashboard
//   --db-batch <dir> [--versions <dir>]   the one batch of writes for the data dashboard
//   --stale-check   exit 1 and print the refresh command when state is newer than the last refresh
//   --record-refresh <file>   record the file mtime as the last refresh
//   --summary [--mode run|catchup] [--usage <json>] [--now <epoch s>] [--json] [--unattended] [--usage-file <path>] [--floor <pct>] [--weekly-target <pct>] [--five-hour-target <pct>] [--no-spawn-at <pct>] [--lane <name>] [--stop-workers-at <pct>] [--parallel-max <n>] [--merge-mode <immediate|gated-batch|leave-open>] [--scope-milestone <name>] [--scope-labels <a,b>] [--usage-budget <on|off>] [--kaizen <on|off>] [--staging <on|off>]   the launch summary
//   target [--stated <repo>] [--json]   resolve the target repository
//   activity [--window <days>d] [--json]   runs, agent time and pull requests per initiative (default 7d)
//   usage-caps --enabled <true|false> [--stop-workers-at <6-100>] [--target-at-reset <1-100|none>]
//   release-contract --answer <confirm|edit|keep> [--release-json <json>]
import * as fs from 'fs';
import * as path from 'path';
import { defaultCampaignDir, parseStatusArgs } from './lib/campaign-status/cli.ts';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { readJsonFile, writeJsonAtomic } from './lib/fs.ts';
import type { ReleaseContractAnswer } from './lib/campaign-status/launch-config-rows.ts';
import type { ConfigSummaryInput } from './lib/campaign-status/types.ts';

// This file parses and dispatches. Each mode imports its own modules when it runs, so nothing here
// may import or re-export one of them statically (`startup-modules.test.ts`). The import paths are
// literals: the plugin build finds the files to ship by reading them (`runtimeScriptClosure`).

const TARGET_USAGE = 'Usage: campaign-status.ts target [--stated <repo name, owner/repo or URL>] [--json] [--campaign-dir <dir>]';

/**
 * `target`: the first step of a `run` or `catchup` start, before any write (`launch-gate.md`
 * § Target check). Prints the resolved repository and campaign directory; reads `config.json` when
 * present and never needs a campaign. Exit 0: no stated target, or it names the resolved repository.
 * Exit 3: it names another one (the output carries the one Continue here / Stop question). Exit 2:
 * usage. Exit 1: `config.json` exists but cannot be read as JSON.
 */
async function printTarget(argv: string[]): Promise<void> {
  const { readLaunchTarget, statedTargetMatches, targetCard, targetLine } = await import('./lib/campaign-status/launch-target.ts');
  let flags: ReturnType<typeof parseFlags>;
  try {
    flags = parseFlags(argv);
    const unknown = unknownFlagKeys(flags, ['stated', 'json', 'campaign-dir']);
    if (unknown.length > 0) throw new Error(`unknown flag ${unknown.map((k) => `--${k}`).join(', ')}. ${TARGET_USAGE}`);
    if (flags.stated !== undefined && (typeof flags.stated !== 'string' || flags.stated.trim() === '')) throw new Error(`--stated requires a repository. ${TARGET_USAGE}`);
    if (flags['campaign-dir'] !== undefined && typeof flags['campaign-dir'] !== 'string') throw new Error(`--campaign-dir requires a directory. ${TARGET_USAGE}`);
  } catch (error) {
    console.error(`status target: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
  }
  const campaignDir = typeof flags['campaign-dir'] === 'string' ? path.resolve(flags['campaign-dir']) : defaultCampaignDir();
  const configPath = path.join(campaignDir, 'config.json');
  let config: { repo?: unknown } = {};
  try {
    if (fs.existsSync(configPath)) config = (readJsonFile(configPath, configPath) ?? {}) as { repo?: unknown };
  } catch (error) {
    console.error(`status target: ${configPath} is unreadable: ${(error instanceof Error ? error.message : String(error)).split('\n')[0]}`);
    process.exit(1);
  }
  const target = readLaunchTarget(campaignDir, typeof config.repo === 'string' ? config.repo : undefined);
  const stated = typeof flags.stated === 'string' ? flags.stated.trim() : null;
  const mismatch = stated !== null && !statedTargetMatches(stated, target);
  if (flags.json === true) {
    const card = mismatch && stated !== null ? { card: targetCard(target, stated) } : {};
    console.log(JSON.stringify({ repo: target.repo, campaign_dir: target.campaignDir, source: target.source, stated, mismatch, ...card }, null, 2));
  } else {
    console.log(targetLine(target));
    if (mismatch) console.log(`Stated target ${stated} is not ${target.repo ?? 'a resolved repository'}: ask Continue here / Stop before any config write.`);
  }
  if (mismatch) process.exit(3);
}

const USAGE_CAPS_USAGE = 'Usage: campaign-status.ts usage-caps --enabled <true|false> [--stop-workers-at <6-100>] [--target-at-reset <1-100|none>] [--campaign-dir <dir>]';

/** `usage-caps`: print the `usage_budget` block the owner's Adjust answers produce; the caller writes it. Exits 2 on a bad answer. */
async function printUsageCaps(argv: string[]): Promise<void> {
  const { usageCapsPatch } = await import('./lib/campaign-status/usage-caps.ts');
  try {
    const flags = parseFlags(argv);
    const unknown = unknownFlagKeys(flags, ['enabled', 'stop-workers-at', 'target-at-reset', 'campaign-dir']);
    if (unknown.length > 0) throw new Error(`unknown flag ${unknown.map((k) => `--${k}`).join(', ')}. ${USAGE_CAPS_USAGE}`);
    const num = (name: string): number | null => {
      const v = flags[name];
      if (v === undefined) return null;
      const n = typeof v === 'string' ? Number(v) : NaN;
      if (!Number.isFinite(n)) throw new Error(`--${name} requires a number. ${USAGE_CAPS_USAGE}`);
      return n;
    };
    if (flags.enabled !== 'true' && flags.enabled !== 'false') throw new Error(`--enabled requires true or false. ${USAGE_CAPS_USAGE}`);
    const target = flags['target-at-reset'] === 'none' ? null : flags['target-at-reset'] === undefined ? undefined : num('target-at-reset');
    const campaignDir = typeof flags['campaign-dir'] === 'string' ? path.resolve(flags['campaign-dir']) : path.join(process.cwd(), '.blackhole');
    const configPath = path.join(campaignDir, 'config.json');
    // A first bootstrap asks for the caps before it writes config.json.
    const config = (fs.existsSync(configPath) ? readJsonFile(configPath, configPath) : {}) as { usage_budget?: Record<string, unknown> };
    console.log(JSON.stringify(usageCapsPatch({ enabled: flags.enabled === 'true', stopWorkersAt: num('stop-workers-at'), targetAtReset: target }, config.usage_budget ?? {}), null, 2));
  } catch (error) {
    console.error(`status usage-caps: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
  }
}

const RELEASE_CONTRACT_USAGE = 'Usage: campaign-status.ts release-contract --answer <confirm|edit|keep> [--release-json <json object, edit only>] [--campaign-dir <dir>]';

/**
 * `release-contract`: write the owner's answer to the Release contract question into `config.json`
 * (confirm: the proposed block, edit: `--release-json`, keep: nothing). Every other key is kept.
 * Exits 2 on a bad answer, an invalid block or an already declared contract.
 */
async function writeReleaseContract(argv: string[]): Promise<void> {
  try {
    const flags = parseFlags(argv);
    const unknown = unknownFlagKeys(flags, ['answer', 'release-json', 'campaign-dir']);
    if (unknown.length > 0) throw new Error(`unknown flag ${unknown.map((k) => `--${k}`).join(', ')}. ${RELEASE_CONTRACT_USAGE}`);
    if (flags.answer !== 'confirm' && flags.answer !== 'edit' && flags.answer !== 'keep') throw new Error(`--answer requires confirm, edit or keep. ${RELEASE_CONTRACT_USAGE}`);
    if (flags.answer === 'keep') return;
    const { proposedReleaseBlock, releaseContractPatch } = await import('./lib/campaign-status/launch-config-rows.ts');
    const { readReleaseDiscovery } = await import('./lib/release-discovery.ts');
    const { readReleaseContract } = await import('./lib/version-bump-model.ts');
    const campaignDir = typeof flags['campaign-dir'] === 'string' ? path.resolve(flags['campaign-dir']) : path.join(process.cwd(), '.blackhole');
    const configPath = path.join(campaignDir, 'config.json');
    const config = readJsonFile(configPath, configPath) as Record<string, unknown>;
    const contract = readReleaseContract(config);
    if (contract.declared) throw new Error('release is already declared: edit config.json directly');
    let answer: ReleaseContractAnswer;
    if (flags.answer === 'edit') {
      if (typeof flags['release-json'] !== 'string') throw new Error(`--answer edit requires --release-json. ${RELEASE_CONTRACT_USAGE}`);
      answer = { kind: 'edit', release: JSON.parse(flags['release-json']) as Record<string, unknown> };
    } else {
      answer = { kind: 'confirm' };
    }
    const model = contract.versionBump.model;
    const proposal = answer.kind === 'confirm' ? proposedReleaseBlock(model, readReleaseDiscovery(path.dirname(campaignDir), model)) : {};
    const release = releaseContractPatch(answer, proposal);
    if (release !== null) writeJsonAtomic(configPath, { ...config, release });
  } catch (error) {
    console.error(`status release-contract: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
  }
}

const ACTIVITY_USAGE = 'Usage: campaign-status.ts activity [--window <days>d] [--json] [--campaign-dir <dir>]';

/** What each initiative cost and delivered lately, from the decision log alone: no forge call. */
async function printActivity(argv: string[]): Promise<void> {
  const { initiativeActivity, renderActivity, windowDays } = await import('./lib/initiative-activity.ts');
  const { readDecisionEvents } = await import('./lib/decision-events.ts');
  try {
    const flags = parseFlags(argv);
    const unknown = unknownFlagKeys(flags, ['window', 'json', 'campaign-dir']);
    if (unknown.length) throw new Error(`unknown flag --${unknown[0]}. ${ACTIVITY_USAGE}`);
    const days = flags.window === undefined ? 7 : typeof flags.window === 'string' ? windowDays(flags.window) : null;
    if (days === null) throw new Error(`--window requires a number of days such as 7d. ${ACTIVITY_USAGE}`);
    if (flags.json !== undefined && flags.json !== true) throw new Error(`--json takes no value. ${ACTIVITY_USAGE}`);
    const stray = argv.find((arg, i) => !arg.startsWith('--') && !['--window', '--campaign-dir'].includes(argv[i - 1]));
    if (stray !== undefined) throw new Error(`unexpected argument ${stray}. ${ACTIVITY_USAGE}`);
    if (flags['campaign-dir'] === true) throw new Error(`--campaign-dir requires a directory. ${ACTIVITY_USAGE}`);
    const campaignDir = typeof flags['campaign-dir'] === 'string' ? path.resolve(flags['campaign-dir']) : defaultCampaignDir();
    const report = initiativeActivity(readDecisionEvents(campaignDir), days, new Date());
    console.log(flags.json === true ? JSON.stringify(report, null, 2) : renderActivity(report));
  } catch (error) {
    console.error(`status: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
  }
}

async function main() {
  if (process.argv[2] === 'activity') return printActivity(process.argv.slice(3));
  if (process.argv[2] === 'release-contract') return writeReleaseContract(process.argv.slice(3));
  if (process.argv[2] === 'usage-caps') return printUsageCaps(process.argv.slice(3));
  if (process.argv[2] === 'target') return printTarget(process.argv.slice(3));
  let args: ReturnType<typeof parseStatusArgs>;
  try {
    args = parseStatusArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`status: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
  }
  const { mode, campaignDir, skipGh, outPath, dataDir, dbBatchDir, versionsDir, usage, now, summaryJson, catchup, unattended, launchOverrides } = args;
  // The flag unlocks the local outputs only; the page, `--data` and `--db-batch` are published surfaces and always withhold.
  const includeSecurityText = parseFlags(process.argv.slice(2))['include-security-text'] === true && (mode === 'json' || mode === 'dashboard');

  // Both modes answer from the filesystem alone: no forge call, no report build.
  if (mode === 'stale-check') {
    const { checkStale, REFRESH_COMMAND } = await import('./lib/campaign-status/stale-check.ts');
    const result = checkStale(campaignDir);
    if (result.disabled) {
      console.log(result.reason);
      return;
    }
    if (!result.stale) return;
    console.log(`${result.reason}\nRefresh: ${REFRESH_COMMAND} (see status-page.md § Refresh procedure)`);
    process.exit(1);
  }
  if (mode === 'record-refresh') {
    const { recordRefresh } = await import('./lib/campaign-status/stale-check.ts');
    try {
      console.log(`status refresh recorded: ${recordRefresh(campaignDir, args.recordRefreshFile as string)}`);
    } catch (error) {
      console.error(`status: ${error instanceof Error ? error.message : String(error)}`);
      process.exit(2);
    }
    return;
  }

  if (mode === 'summary') {
    const { printLaunchSummary } = await import('./lib/campaign-status/launch-cli.ts');
    return printLaunchSummary(campaignDir, skipGh, usage, now, summaryJson, catchup, unattended, launchOverrides);
  }

  const { CampaignNotFoundError, loadCampaignState } = await import('./lib/campaign-status/state.ts');

  if (mode === 'config-summary') {
    // The routine-resume confirmation gate (coordinator.md § Bootstrap preflight) prints only
    // this — no forge call, no queue/ledger rendering.
    const { renderConfigSummary } = await import('./lib/campaign-status/config-summary.ts');
    let config: ConfigSummaryInput;
    try {
      config = loadCampaignState(campaignDir).config;
    } catch (error) {
      if (error instanceof CampaignNotFoundError) return console.log(error.message);
      throw error;
    }
    console.log(renderConfigSummary(config));
    return;
  }

  const { collectStatusReport } = await import('./lib/campaign-status/collect.ts');
  let collected: Awaited<ReturnType<typeof collectStatusReport>>;
  try {
    collected = await collectStatusReport(campaignDir, skipGh, undefined, undefined, { includeSecurityText });
  } catch (error) {
    // "No campaign here" is a normal, expected state (fresh checkout, wrong --campaign-dir) —
    // print the message and exit 0 (falling off main() already does; no process.exit needed).
    // Anything else (e.g. a corrupt config.json) rethrows uncaught, preserving today's
    // crash-with-stack-trace behavior — AC 2 requires the two cases stay distinguishable.
    if (error instanceof CampaignNotFoundError) {
      console.log(error.message);
      return;
    }
    throw error;
  }
  const { report, state, host, crossRepoBlockers } = collected;

  if (mode === 'json' || mode === 'html' || mode === 'data' || mode === 'db-batch') {
    // stdout carries the JSON, the page path or the row files, so the loud lines go to stderr.
    if (mode !== 'json') for (const alert of report.alerts) console.error(alert.message);
    if (mode === 'json') {
      console.log(JSON.stringify(report, null, 2));
      return;
    }
    if (mode === 'data') {
      const { writeStatusData } = await import('./lib/campaign-status/data.ts');
      for (const file of writeStatusData(dataDir as string, report)) console.log(file);
      return;
    }
    if (mode === 'db-batch') {
      const { loadVersions, writeDbBatch } = await import('./lib/campaign-status/data.ts');
      try {
        console.log(writeDbBatch(dbBatchDir as string, report, versionsDir ? loadVersions(versionsDir) : { docs: {} }));
      } catch (error) {
        console.error(`status: ${error instanceof Error ? error.message : String(error)}`);
        process.exit(1);
      }
      return;
    }
    const { renderStatusHtml } = await import('./lib/campaign-status/html.ts');
    const target = outPath ?? path.join(campaignDir, '.tmp', 'status.html');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(`${target}.tmp`, renderStatusHtml(report));
    fs.renameSync(`${target}.tmp`, target);
    console.log(target);
    return;
  }

  const { formatDashboard } = await import('./lib/campaign-status/dashboard.ts');
  const { ownerGateLabelOf } = await import('./lib/campaign-status/blocked-classes.ts');
  const { readStatusAlerts } = await import('./lib/campaign-status/staleness.ts');
  const { readLaneConfig } = await import('./lib/lane.ts');
  const { readScope } = await import('./forge-scope.ts');
  const dashboard = formatDashboard({
    scope: readScope(state.config),
    checkpoint: state.checkpoint,
    queue: state.queue,
    ledger: state.ledger,
    forge: report.forge,
    checkpointBody: state.checkpointBody,
    view: report,
    crossRepoBlockers,
    lane: readLaneConfig(state.config as { catchup?: unknown }).lane,
    ownerGateLabel: ownerGateLabelOf(state.config),
    includeSecurityText,
  });

  for (const alert of readStatusAlerts(campaignDir, state, report.generated_at)) console.log(alert.message);
  console.log(dashboard);
  if (host.pace) console.log(host.pace);
}

if (import.meta.main) {
  await main();
}
