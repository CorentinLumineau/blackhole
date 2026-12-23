import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { buildBudgetPanel, givenBudgetPanel, readBudgetPanel, resolveBudgetSettings } from './budget.ts';
import { adjustPacing, applyOverrides, floorBudget, readPacing, resolveCatchup } from '../catchup.ts';
import { DEFAULT_USAGE_BUDGET } from '../usage-budget.ts';
import { resolveHost, usageSourceFor } from '../usage-source.ts';
import { readPublishState, statusPageEnabled } from './staleness.ts';
import { releaseContractLine } from './launch-config-rows.ts';
import { buildLaunchSummary, gateCards, renderLaunchSummary, type CatchupInput } from './launch-summary.ts';
import { readReleaseDiscovery, type ReleaseDiscovery } from '../release-discovery.ts';
import { readReleaseContract } from '../version-bump-model.ts';
import { PEER_LEASE_MINUTES, type DetectResult } from '../peer-campaigns.ts';
import { readLaunchPeers } from './launch-peers.ts';
import type { StatusArtifact, StatusPageInput } from './status-page-row.ts';
import type { RateLimits } from '../rate-limit-cache.ts';
import { parseUsage } from '../../usage-budget.ts';
import { CampaignNotFoundError } from './state.ts';
import { liveAccountWindows, readUsageHistory, USAGE_HISTORY_FILE } from '../usage-history.ts';
import type { CatchupArgs, LaunchOverrides, QueueJson } from './types.ts';
import { applyLaunchOverrides, effectiveConfig, launchRefusal, renderEffectiveConfig, type EffectiveConfig } from './launch-overrides.ts';
import { pluginVersionWarning, readPluginVersion, readPluginVersionCheck } from '../plugin-drift.ts';
import { readPluginUpdateDetail } from '../../plugin-update-signal.ts';
import { projectIdentity } from '../../project-identity.ts';
import { collectStatusReport, PLUGIN_ROOT, readOptionalJson } from './collect.ts';
import { readLaunchTarget } from './launch-target.ts';

/** The shipped status-page template's `bh-template-version`, or null when it cannot be read. */
export function readTemplateVersion(pluginRoot: string = PLUGIN_ROOT): number | null {
  try {
    const html = fs.readFileSync(path.join(pluginRoot, 'templates', 'status-dashboard', 'index.html'), 'utf-8');
    const match = /<meta name="bh-template-version" content="(\d+)">/.exec(html);
    return match ? Number(match[1]) : null;
  } catch {
    return null;
  }
}

/** The Status page row's inputs: config, host, `status-artifact.json` and the shipped template version. */
function readStatusPageInput(campaignDir: string, config: Parameters<typeof statusPageEnabled>[0], nowIso: string): StatusPageInput {
  const artifactRead = readOptionalJson(path.join(campaignDir, 'status-artifact.json'));
  const artifact =
    artifactRead.status === 'ok' && artifactRead.value && typeof artifactRead.value === 'object' && !Array.isArray(artifactRead.value)
      ? (artifactRead.value as StatusArtifact)
      : null;
  return {
    enabled: statusPageEnabled(config),
    publishExpected: readPublishState(campaignDir).publishExpected,
    artifact,
    artifactError: artifactRead.status === 'error' ? artifactRead.error : null,
    templateVersion: readTemplateVersion(),
    nowIso,
  };
}

/**
 * The launch gate's print-only mode: this invocation is `--unattended` (the scheduled catchup), or
 * the run context reports no question channel. Never config: not `decisions.mode` (ADR-059 D5), and
 * not a retired `sleep_mode` block, so a forgotten flag can never silently skip an interactive gate.
 */
function readPrintOnly(campaignDir: string, unattended: boolean): { printOnly: boolean; warning: string | null } {
  const runContextRead = readOptionalJson(path.join(campaignDir, 'run-context.json'));
  if (runContextRead.status === 'error') {
    return {
      printOnly: unattended,
      warning: `Corrupt run-context.json (${runContextRead.error}); could not read question channel.`,
    };
  }
  const route = (runContextRead.status === 'ok' && runContextRead.value ? runContextRead.value : {}) as { route?: { question_channel?: unknown } };
  return {
    printOnly: unattended || route.route?.question_channel === 'none',
    warning: null,
  };
}

/** The recent PR trailers and proposed bump for the Release contract row. Git that cannot be read never aborts the launch: the reason is a warning. */
function readDiscovery(repoRoot: string, config: Record<string, unknown>): { release?: ReleaseDiscovery; warning: string | null } {
  try {
    return { release: readReleaseDiscovery(repoRoot, readReleaseContract(config).versionBump.model), warning: null };
  } catch (error) {
    // Git puts the cause on its `fatal:` line, after the command that failed and before any advice.
    const lines = (error instanceof Error ? error.message : String(error)).split('\n');
    return { warning: `Release contract: no version bump is proposed (${lines.find((line) => line.startsWith('fatal')) ?? lines[0]})` };
  }
}

/**
 * `--summary`: the launch gate's 14 rows and question cards. The Budget row reads the same
 * `BudgetPanel` the status page shows: built from `--usage` (restricted to `usage_budget.windows`)
 * when given, else from the host's usage source at `--now`, as `report.budget` is.
 */
/**
 * The catchup launch inputs: the preset with this invocation's overrides applied, the pace reading
 * through the provider chain (`--usage-file` first), and the floor budget the Budget row judges by.
 * An invalid `catchup` block becomes `{ invalid }`, shown on the Pacing row; a bad override exits 2.
 */
function readCatchup(config: Record<string, unknown>, host: ReturnType<typeof resolveHost>, flags: CatchupArgs, nowS: number, historyPath: string) {
  let preset;
  try {
    preset = resolveCatchup(config);
  } catch (error) {
    return { input: { invalid: error instanceof Error ? error.message : String(error) } as CatchupInput, budget: null, pacing: null, preset: null };
  }
  try {
    preset = applyOverrides(preset, { floor_pct: flags.floorPct ?? undefined, weekly_target_pct: flags.weeklyTarget ?? undefined, five_hour_target_pct: flags.fiveHourTarget ?? undefined, no_spawn_at: flags.noSpawnAt ?? undefined, stop_workers_at: flags.stopWorkersAt ?? undefined, lane: flags.lane ?? undefined });
    const source = usageSourceFor(host, config, { usageFile: flags.usageFile ?? undefined, historyPath, recordHistory: false });
    const reading = source.read(nowS);
    const pacing = readPacing(source.report(nowS), preset, nowS);
    const floorPct = flags.floorPct ?? pacing.floor_pct;
    const settings = resolveBudgetSettings(config);
    const budget = floorBudget(settings.invalid === null ? settings.budget : DEFAULT_USAGE_BUDGET, preset, floorPct ?? 100);
    const panel = buildBudgetPanel({
      limits: reading.limits,
      reason: reading.reason,
      ageSeconds: 0,
      now: nowS,
      config,
      source: reading.source,
      budget,
      catchup: { floor: floorPct ?? 100, preset, parallelMax: flags.parallelMax },
    });
    const overridden = (['floorPct', 'weeklyTarget', 'fiveHourTarget', 'noSpawnAt', 'stopWorkersAt', 'lane', 'parallelMax'] as const)
      .filter((k) => flags[k] !== null)
      .map((k) => ({ floorPct: '--floor', weeklyTarget: '--weekly-target', fiveHourTarget: '--five-hour-target', noSpawnAt: '--no-spawn-at', stopWorkersAt: '--stop-workers-at', lane: '--lane', parallelMax: '--parallel-max' })[k]);
    return { input: { preset, floorPct, pacing, budget, overridden, parallelMax: flags.parallelMax } as CatchupInput, budget: panel, pacing: adjustPacing(pacing, floorPct), preset };
  } catch (error) {
    console.error(`status --summary: ${error instanceof Error ? error.message : String(error)}`);
    return process.exit(2);
  }
}

/**
 * Peer detection for the Peers row (ADR-057): the clone registry plus, unless `--no-gh`, the forge
 * leg for the issues this run takes next or has in flight. Undefined outside a git clone, so the row
 * shows the configured role; a detection that throws inside a clone fails closed as one unreadable record.
 */
async function readPeers(campaignDir: string, queue: QueueJson | undefined, config: unknown, skipGh: boolean): Promise<DetectResult | undefined> {
  try {
    const peers = await readLaunchPeers(campaignDir, queue, config, { skipForge: skipGh });
    for (const note of peers?.notes ?? []) console.error(`status --summary: ${note}`);
    return peers?.result;
  } catch (error) {
    console.error(`status --summary: peer detection failed: ${error instanceof Error ? error.message : String(error)}`);
    return { verdict: 'unknown', reach: 'clone', unreadable: 1, unreadable_files: ['(detection failed)'], peers: [] };
  }
}

/**
 * `--summary`: the launch gate's rows and question cards (14 for `run` and for
 * `--mode catchup`). The Budget row reads the same `BudgetPanel` the status page shows: built from
 * `--usage` (restricted to `usage_budget.windows`) when given, else from the host's usage source at
 * `--now`, as `report.budget` is. A catchup reads `--usage-file` through the same source chain.
 */
export async function printLaunchSummary(
  campaignDir: string,
  skipGh: boolean,
  usageJson: string | null,
  now: number | null,
  asJson: boolean,
  catchupFlags: CatchupArgs | null,
  unattended: boolean,
  launchOverrides: LaunchOverrides | null,
) {
  let usage: RateLimits | null = null;
  if (usageJson !== null) {
    try {
      usage = parseUsage(usageJson);
    } catch (error) {
      console.error(`status --summary: ${error instanceof Error ? error.message : String(error)}`);
      process.exit(2);
    }
  }
  const nowS = now ?? Math.floor(Date.now() / 1000);
  const nowIso = new Date(nowS * 1000).toISOString();
  let collected: Awaited<ReturnType<typeof collectStatusReport>>;
  try {
    collected = await collectStatusReport(campaignDir, skipGh, nowIso, undefined, { summaryOnly: true });
  } catch (error) {
    if (error instanceof CampaignNotFoundError) return console.log(error.message);
    throw error;
  }
  let config = collected.state.config as Record<string, unknown>;
  let effective: EffectiveConfig | null = null;
  if (launchOverrides) {
    // Headless run: overrides live in this copy only (config.json is never written), and a missing required setting stops the launch (exit 4).
    try {
      const applied = applyLaunchOverrides(config, launchOverrides);
      config = applied.config;
      effective = effectiveConfig(config, applied.overridden);
    } catch (error) {
      console.error(`status --summary: ${error instanceof Error ? error.message : String(error)}`);
      process.exit(2);
    }
    const refusal = launchRefusal(config);
    if (refusal) {
      console.error(refusal);
      process.exit(4);
    }
  }
  const host = resolveHost(campaignDir, process.env);
  const catchup = catchupFlags ? readCatchup(config, host, catchupFlags, nowS, path.join(campaignDir, USAGE_HISTORY_FILE)) : null;
  const printOnlyState = readPrintOnly(campaignDir, unattended);
  const discovery = readDiscovery(path.dirname(path.resolve(campaignDir)), config);
  const rows = buildLaunchSummary({
    report: collected.report,
    config,
    budget: catchup?.budget ?? (usage ? givenBudgetPanel(usage, config, nowS) : readBudgetPanel(config, host, nowS, path.join(campaignDir, USAGE_HISTORY_FILE))),
    statusPage: readStatusPageInput(campaignDir, collected.state.config, nowIso),
    catchup: catchup?.input,
    peers: await readPeers(campaignDir, collected.state.heldQueue, config, skipGh),
    queue: collected.state.heldQueue,
    release: discovery.release,
    printOnly: printOnlyState.printOnly,
    accountWindows: liveAccountWindows(readUsageHistory(path.join(campaignDir, USAGE_HISTORY_FILE)), nowS, PEER_LEASE_MINUTES * 60).length,
  });
  const versionWarning = pluginVersionWarning(
    readPluginVersionCheck({ running: readPluginVersion(PLUGIN_ROOT), homeDir: os.homedir(), pluginName: projectIdentity.name }),
  );
  const pluginUpdateWarningLine = readPluginUpdateDetail(campaignDir);
  const repoRoot = path.dirname(path.resolve(campaignDir));
  const releaseLine = releaseContractLine(config, (rel) => fs.existsSync(path.join(repoRoot, rel)));
  const warnings = [versionWarning, pluginUpdateWarningLine, releaseLine, discovery.warning, printOnlyState.warning].filter((w): w is string => Boolean(w));
  const target = readLaunchTarget(campaignDir, collected.state.config.repo);
  if (asJson) {
    const pacing = catchup?.pacing ? { pacing: { ...catchup.pacing, preset: catchup.preset } } : {};
    const targetJson = { repo: target.repo, campaign_dir: target.campaignDir, source: target.source };
    const effectiveJson = effective ? { effective_config: effective } : {};
    console.log(JSON.stringify({ target: targetJson, rows, cards: gateCards(rows, { printOnly: printOnlyState.printOnly }), warnings, ...effectiveJson, ...pacing }, null, 2));
    return;
  }
  console.log(renderLaunchSummary(rows, warnings, target) + (effective ? `\n${renderEffectiveConfig(effective)}` : ''));
}
