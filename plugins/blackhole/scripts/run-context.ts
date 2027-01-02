import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { readJsonFile, writeJsonAtomic } from './lib/fs.ts';
import { resolveUsageBudget } from './lib/usage-budget.ts';
import { usageSourceFor, type UsageReading } from './lib/usage-source.ts';
import { checkForgeAuthSync } from './lib/forge-doctor.ts';
import { resolveForgeForRepo } from './lib/forge-detection.ts';
import { retiredSleepModeWarning } from './lib/campaign-status/pending-decisions.ts';
import { pluginVersionWarning, readPluginVersion, readPluginVersionCheck } from './lib/plugin-drift.ts';
import { claudeConfigDir } from './lib/rate-limit-cache.ts';
import { pluginUpdateWarning, checkPluginReleaseUpdate } from './lib/plugin-update.ts';
import { defaultLsRemoteTags, writePluginUpdateSignalAtomic, buildPluginUpdateSignal } from './plugin-update-signal.ts';
import { mercureCompanion, mercureDriftWarning, readInstalledMercure } from './lib/mercure-drift.ts';
import { projectIdentity } from './project-identity.ts';
import { keepAwakeStatus, systemHoldDeps } from './lib/campaign-status/keep-awake.ts';
import { USAGE_HISTORY_FILE } from './lib/usage-history.ts';
import { probeStackApi } from './lib/native-stack.ts';
import {
  AGENT_TOOLS,
  detectLinkedWorktree,
  detectRunContext,
  detectWorktreeAdd,
  routeRunContext,
  type AgentTool,
  CONFIGURED_HOSTS,
  HOST_CHOICES_PIPE,
  type ConfiguredHost,
  type StateStore,
  type Surface,
} from './lib/run-context.ts';
import { ensureStateIgnored } from './lib/repo-state-kind.ts';

// Writes .blackhole/run-context.json (the context, the route, the host's usage source with the
// windows its reading shows, the keep-awake hold's state and the companion plugins' drift) and prints the resolved route (ADR-046). Exit 1 when the
// campaign is missing a capability it cannot start without, so bootstrap can refuse by exit code.

const USAGE =
  `Usage: bun run scripts/run-context.ts --tools <comma list> [--host ${HOST_CHOICES_PIPE}] ` +
  '[--surface local|cloud|project-thread|headless] [--persistent-disk yes|no] [--state-store local|branch] [--campaign-dir <dir>] [--no-write]\n' +
  `  tools: ${AGENT_TOOLS.join(', ')}`;
const HOSTS = Object.keys(CONFIGURED_HOSTS) as ConfiguredHost[];
const SURFACES: Surface[] = ['local', 'cloud', 'project-thread', 'headless'];

const isStateStore = (value: unknown): value is StateStore => value === 'local' || value === 'branch';

const fail = (message: string): never => {
  console.error(`${message}\n${USAGE}`);
  process.exit(2);
};

export const parseTools = (raw: string): AgentTool[] => {
  const tools = raw.split(',').map((t) => t.trim()).filter(Boolean);
  const unknown = tools.filter((t) => !(AGENT_TOOLS as readonly string[]).includes(t));
  if (unknown.length) throw new Error(`unknown tool(s): ${unknown.join(', ')}`);
  return tools as AgentTool[];
};

type Config = { config: Record<string, unknown>; unreadable: boolean };
const readConfig = (configPath: string): Config => {
  if (!fs.existsSync(configPath)) return { config: {}, unreadable: false };
  try {
    return { config: readJsonFile(configPath, configPath) as Record<string, unknown>, unreadable: false };
  } catch {
    return { config: {}, unreadable: true };
  }
};

// An unreadable config or an invalid block must not look like a missing capability (exit 1): the
// budget counts as disabled and the run says so.
const usageBudgetEnabled = ({ config, unreadable }: Config): { enabled: boolean; unreadable: boolean } => {
  if (unreadable) return { enabled: false, unreadable };
  try {
    return { enabled: resolveUsageBudget(config).enabled, unreadable: false };
  } catch {
    return { enabled: false, unreadable: true };
  }
};

/** The host's usage source and the windows its current reading shows (usage-source.ts). */
const detectUsage = (host: Parameters<typeof usageSourceFor>[0], config: Record<string, unknown>, historyPath: string): Omit<UsageReading, 'limits'> => {
  try {
    const { source, windows, reason } = usageSourceFor(host, config, { historyPath }).read(Math.floor(Date.now() / 1000));
    return { source, windows, reason };
  } catch (err) {
    return { source: 'none', windows: [], reason: `usage source config invalid: ${(err as Error).message}` };
  }
};

const main = () => {
  const flags = parseFlags(process.argv.slice(2));
  const unknown = unknownFlagKeys(flags, ['tools', 'host', 'surface', 'persistent-disk', 'state-store', 'campaign-dir', 'no-write']);
  if (unknown.length) fail(`unknown flag(s): ${unknown.map((k) => `--${k}`).join(', ')}`);
  if (typeof flags.tools !== 'string') fail('missing --tools');
  let tools: AgentTool[] = [];
  try {
    tools = parseTools(flags.tools as string);
  } catch (err) {
    fail((err as Error).message);
  }
  const host = flags.host as ConfiguredHost | undefined;
  if (host !== undefined && !HOSTS.includes(host)) fail(`invalid --host ${String(host)}`);
  const surface = flags.surface as Surface | undefined;
  if (surface !== undefined && !SURFACES.includes(surface)) fail(`invalid --surface ${String(surface)}`);
  const disk = flags['persistent-disk'];
  if (disk !== undefined && disk !== 'yes' && disk !== 'no') fail('invalid --persistent-disk (yes|no)');
  const stateStoreFlag = flags['state-store'];
  if (stateStoreFlag !== undefined && !isStateStore(stateStoreFlag)) fail('invalid --state-store (local|branch)');

  // Campaign state belongs to `--campaign-dir` (defaulting to `.blackhole` in the working directory),
  // so forge, worktree, and git-exclude probes inspect that campaign's repository root rather than `process.cwd()`.
  const campaignDirFlag = flags['campaign-dir'];
  if (campaignDirFlag !== undefined && (typeof campaignDirFlag !== 'string' || !campaignDirFlag.trim())) {
    fail('invalid --campaign-dir (non-empty path required)');
  }
  const campaignDir = path.resolve(typeof campaignDirFlag === 'string' ? campaignDirFlag : '.blackhole');
  const repoRoot = path.dirname(campaignDir);
  const config = readConfig(path.join(campaignDir, 'config.json'));
  // The flag wins over config.json's `state_store`; with neither, routeRunContext derives the store.
  const configStateStore = config.config.state_store;
  if (configStateStore !== undefined && !isStateStore(configStateStore)) fail('invalid config.json state_store (local|branch)');
  const stateStore = (stateStoreFlag ?? configStateStore) as StateStore | undefined;
  const resolvedForge = resolveForgeForRepo(
    repoRoot,
    typeof config.config.forge === 'string' ? config.config.forge : undefined,
  );
  // The gh/rest channels reach GitHub only: on a Gitea or GitLab repo `gh auth status` still
  // succeeds for github.com while `gh pr` / `gh issue` cannot resolve the remote.
  const githubForge = !resolvedForge.ok || resolvedForge.forge === 'github';
  const probed = githubForge ? checkForgeAuthSync('github').channel : undefined;
  const ghAuthenticated = probed === 'gh';
  const restReachable = probed === 'rest';
  const restToken = githubForge && Boolean(process.env.GH_TOKEN || process.env.GITHUB_TOKEN);
  const stackApi = probeStackApi({
    repo: typeof config.config.repo === 'string' ? config.config.repo : null,
    forge: resolvedForge.ok ? resolvedForge.forge : null,
    forgeChannel: ghAuthenticated ? 'gh' : restReachable || restToken ? 'rest' : null,
  });
  const linkedWorktree = detectLinkedWorktree(repoRoot);
  const worktreeAdd = detectWorktreeAdd(repoRoot);
  const context = detectRunContext(githubForge ? process.env : { ...process.env, GH_TOKEN: undefined, GITHUB_TOKEN: undefined }, { ghAuthenticated, restReachable, stackApi: stackApi.status, linkedWorktree, worktreeAdd }, tools, {
    host,
    surface,
    persistentDisk: disk === undefined ? undefined : disk === 'yes',
  });
  const budget = usageBudgetEnabled(config);
  const route = routeRunContext(context, {
    usageBudgetEnabled: budget.enabled,
    stateStore,
    nonGithubForge: !githubForge && resolvedForge.ok ? resolvedForge.forge : undefined,
  });
  const usage = detectUsage(context.host.value, config.config, path.join(campaignDir, USAGE_HISTORY_FILE));
  const pluginCheck = readPluginVersionCheck({
    running: readPluginVersion(path.join(import.meta.dir, '..')),
    homeDir: os.homedir(),
    claudeConfigDir: claudeConfigDir(),
    pluginName: projectIdentity.name,
  });
  const versionWarning = pluginVersionWarning(pluginCheck);
  const pluginRoot = path.join(import.meta.dir, '..');
  const lsRemoteTagsOutput = defaultLsRemoteTags(pluginRoot);
  const releaseUpdateCheck = checkPluginReleaseUpdate(readPluginVersion(pluginRoot), lsRemoteTagsOutput);
  const releaseUpdateWarning = pluginUpdateWarning(releaseUpdateCheck);
  const mercure = mercureCompanion(readInstalledMercure({ homeDir: os.homedir(), claudeConfigDir: claudeConfigDir() }));
  const mercureWarning = mercureDriftWarning(mercure);
  const keepAwake = keepAwakeStatus(campaignDir, context.persistent_disk.value, systemHoldDeps.identify);
  const retiredSleepMode = retiredSleepModeWarning(config.config);

  if (flags['no-write'] !== true) {
    const record = {
      refreshed_at: new Date().toISOString(),
      context,
      route,
      usage,
      stack_api: stackApi,
      keep_awake: keepAwake,
      plugin: { running: pluginCheck.running, newest: pluginCheck.newest, behind: pluginCheck.behind },
      plugin_release: { running: releaseUpdateCheck.running, newest: releaseUpdateCheck.newest, behind: releaseUpdateCheck.behind },
      companions: { mercure },
    };
    writeJsonAtomic(path.join(campaignDir, 'run-context.json'), record, { ensureDir: true });
    const excluded = path.basename(campaignDir) === '.blackhole' ? ensureStateIgnored(repoRoot) : null;
    if (excluded) console.log(`Ignoring .blackhole/* in ${excluded} (local to this clone, not committed)`);
    writePluginUpdateSignalAtomic(campaignDir, buildPluginUpdateSignal(releaseUpdateCheck.running, lsRemoteTagsOutput));
  }

  console.log(
    `Run context: ${context.host.value} / ${context.surface.value} — pattern ${route.pattern}, ` +
      `forge ${route.forge_channel ?? 'none'}, questions ${route.question_channel}, ` +
      `CI wait ${route.ci_wait}, state ${route.state_store}, schedule ${route.schedule}`,
  );
  console.log(
    usage.windows.length
      ? `  usage ${usage.source} (${usage.windows.join(', ')})`
      : `  usage unavailable: ${usage.reason ?? 'no current window'}`,
  );
  console.log(`  stack-api ${stackApi.status}${stackApi.reason ? ` (${stackApi.reason})` : ''}`);
  if (stackApi.status === 'unknown') console.log('  warn: stack API state unknown, native stacks stay off and base-branch stacking applies');
  if (keepAwake.held) console.log(`  keep-awake: held by ${keepAwake.tool} (pid ${keepAwake.pid})`);
  if (retiredSleepMode) console.log(`  warn: ${retiredSleepMode}`);
  if (budget.unreadable) console.log('  warn: config.json unreadable, usage_budget treated as disabled');
  if (config.unreadable && stateStoreFlag === undefined) console.log('  warn: config.json unreadable, state_store not applied');
  if (versionWarning) console.log(`  warn: ${versionWarning}`);
  if (releaseUpdateWarning) console.log(`  warn: ${releaseUpdateWarning}`);
  if (mercureWarning) console.log(`  warn: ${mercureWarning}`);
  for (const warning of route.warnings) console.log(`  warn: ${warning}`);
  for (const gap of route.missing) console.log(`  missing: ${gap}`);
  process.exit(route.missing.length ? 1 : 0);
};

if (import.meta.main) main();
