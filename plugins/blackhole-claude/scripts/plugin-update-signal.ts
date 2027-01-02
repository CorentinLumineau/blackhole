import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { parseFlags, unknownFlagKeys, validateFlagShape } from './lib/argv-flags.ts';
import {
  readHostPluginState,
  readPluginUpdateSnapshot,
  readPluginVersion,
  writePluginUpdateSnapshot,
  type HostPluginState,
  type PluginUpdateSnapshot,
} from './lib/plugin-drift.ts';
import { checkPluginReleaseUpdate, pluginUpdateStep, pluginUpdateWarning } from './lib/plugin-update.ts';
import { claudeConfigDir } from './lib/rate-limit-cache.ts';
import { root } from './checks/check-utils.ts';
import { projectIdentity } from './project-identity.ts';

// ADR-063 M10 — canonical `.blackhole/plugin-update.json` signal: release-tag check plus
// sanitized host install drift (`host_install`), refreshed each orchestrator turn.

export type PluginUpdateSignal = PluginUpdateSnapshot;

export type LsRemoteTags = (pluginRepoRoot: string, remoteOverride?: string) => string | null;

export const LS_REMOTE_TAGS_TIMEOUT_MS = 5000;

const normalizeRemote = (value: string | undefined): string | undefined => {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
};

const safeRealpath = (p: string): string => {
  try {
    return path.resolve(fs.realpathSync(p));
  } catch {
    return path.resolve(p);
  }
};

const hasOriginRemote = (pluginRepoRoot: string): boolean => {
  const top = spawnSync('git', ['-C', pluginRepoRoot, 'rev-parse', '--show-toplevel'], {
    encoding: 'utf-8',
    timeout: LS_REMOTE_TAGS_TIMEOUT_MS,
  });
  if (top.error || top.status !== 0 || typeof top.stdout !== 'string') return false;
  const toplevel = top.stdout.trim();
  if (!toplevel || safeRealpath(toplevel) !== safeRealpath(pluginRepoRoot)) return false;

  const origin = spawnSync('git', ['-C', pluginRepoRoot, 'remote', 'get-url', 'origin'], {
    encoding: 'utf-8',
    timeout: LS_REMOTE_TAGS_TIMEOUT_MS,
  });
  return !origin.error && origin.status === 0 && typeof origin.stdout === 'string' && origin.stdout.trim().length > 0;
};

const runGitLsRemote = (args: string[]): string | null => {
  const res = spawnSync('git', args, {
    encoding: 'utf-8',
    timeout: LS_REMOTE_TAGS_TIMEOUT_MS,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
  if (res.error || res.status !== 0) return null;
  return typeof res.stdout === 'string' ? res.stdout : '';
};

export const defaultLsRemoteTags: LsRemoteTags = (pluginRepoRoot, remoteOverride) => {
  const explicitRemote = normalizeRemote(remoteOverride) ?? normalizeRemote(process.env.BLACKHOLE_PLUGIN_REPO_URL);
  if (explicitRemote) {
    return runGitLsRemote(['ls-remote', '--tags', explicitRemote]);
  }
  if (hasOriginRemote(pluginRepoRoot)) {
    return runGitLsRemote(['-C', pluginRepoRoot, 'ls-remote', '--tags', 'origin']);
  }
  return runGitLsRemote(['ls-remote', '--tags', projectIdentity.repository]);
};

export const buildPluginUpdateSignal = (
  running: string | null,
  lsRemoteOutput: string | null,
  now: Date = new Date(),
  hostInstall?: HostPluginState,
  updateStep?: string,
): PluginUpdateSignal => {
  const check = checkPluginReleaseUpdate(running, lsRemoteOutput);
  return {
    version: 1,
    refreshed_at: now.toISOString(),
    running: check.running,
    newest: check.newest,
    behind: check.behind,
    detail: pluginUpdateWarning(check, updateStep),
    ...(hostInstall ? { host_install: hostInstall } : {}),
  };
};

export const writePluginUpdateSignalAtomic = (campaignDir: string, signal: PluginUpdateSignal): void => {
  writePluginUpdateSnapshot(campaignDir, signal);
};

const KNOWN_FLAGS = ['campaign-dir', 'plugin-root', 'remote'];
const USAGE = 'Usage: bun run scripts/plugin-update-signal.ts [--campaign-dir <dir>] [--plugin-root <dir>] [--remote <url>]';

export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UsageError';
  }
}

const validateCliArgv = (argv: string[]): void => {
  const flags = parseFlags(argv);
  const unknown = unknownFlagKeys(flags, KNOWN_FLAGS);
  if (unknown.length > 0) {
    throw new UsageError(`unknown flag(s): ${unknown.map((key) => `--${key}`).join(', ')}`);
  }
  const problem = validateFlagShape(argv, { valueFlags: KNOWN_FLAGS });
  if (problem) throw new UsageError(problem);
};

export const resolveCampaignDir = (argv: string[]): string => {
  const value = parseFlags(argv)['campaign-dir'];
  if (value === undefined) return path.resolve('.blackhole');
  if (typeof value !== 'string' || !value.trim()) {
    throw new UsageError('--campaign-dir requires a directory path');
  }
  return path.resolve(value);
};

export const resolvePluginRepoRoot = (argv: string[], ownRoot: string): string => {
  const value = parseFlags(argv)['plugin-root'];
  if (value === undefined) return ownRoot;
  if (typeof value !== 'string' || !value.trim()) {
    throw new UsageError('--plugin-root requires a directory path');
  }
  const resolved = path.resolve(value);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
    throw new Error(`--plugin-root is not an existing directory: ${resolved}`);
  }
  return resolved;
};

export const resolveRemoteOverride = (argv: string[], env: NodeJS.ProcessEnv = process.env): string | undefined => {
  const value = parseFlags(argv)['remote'];
  if (value === undefined) return normalizeRemote(env.BLACKHOLE_PLUGIN_REPO_URL);
  if (typeof value !== 'string' || !value.trim()) {
    throw new UsageError('--remote requires a git remote URL or path');
  }
  return value.trim();
};

export const runPluginUpdateSignal = (
  campaignDir: string,
  pluginRepoRoot: string,
  deps: { lsRemoteTags?: LsRemoteTags; remote?: string; homeDir?: string; pluginName?: string } = {},
): PluginUpdateSignal => {
  const lsRemoteTags = deps.lsRemoteTags ?? defaultLsRemoteTags;
  const running = readPluginVersion(pluginRepoRoot);
  const hostInstall = readHostPluginState({
    running,
    homeDir: deps.homeDir ?? os.homedir(),
    // An injected home is the whole host: the environment must not point outside it.
    claudeConfigDir: deps.homeDir === undefined ? claudeConfigDir() : undefined,
    pluginName: deps.pluginName ?? 'blackhole',
  });
  const signal = buildPluginUpdateSignal(
    running, lsRemoteTags(pluginRepoRoot, deps.remote), new Date(), hostInstall, pluginUpdateStep(pluginRepoRoot, deps.homeDir),
  );
  writePluginUpdateSignalAtomic(campaignDir, signal);
  return signal;
};

/** Format the single-line CLI stdout summary, distinguishing unavailable checks from confirmed current versions. */
export const formatPluginUpdateCliOutput = (signal: PluginUpdateSignal): string => {
  if (signal.detail) return signal.detail;
  const status = signal.newest === null ? 'unavailable' : signal.running === null ? 'unknown' : 'current';
  return `plugin_update=${status} running=${signal.running ?? 'unknown'} newest=${signal.newest ?? 'unknown'}`;
};

/** The advisory line from `.blackhole/plugin-update.json`, or null when absent, unreadable, or up to date. */
export const readPluginUpdateDetail = (campaignDir: string): string | null => {
  const parsed = readPluginUpdateSnapshot(campaignDir);
  return typeof parsed?.detail === 'string' && parsed.detail ? parsed.detail : null;
};

function main(): void {
  const argv = process.argv.slice(2);
  let campaignDir: string;
  let pluginRepoRoot: string;
  let remote: string | undefined;
  try {
    validateCliArgv(argv);
    campaignDir = resolveCampaignDir(argv);
    pluginRepoRoot = resolvePluginRepoRoot(argv, root);
    remote = resolveRemoteOverride(argv);
  } catch (err) {
    const message = (err as Error).message;
    if (err instanceof UsageError) {
      console.error(`${message}\n${USAGE}`);
      process.exit(2);
    }
    console.error(message);
    process.exit(1);
  }
  const signal = runPluginUpdateSignal(campaignDir, pluginRepoRoot, { remote });
  console.log(formatPluginUpdateCliOutput(signal));
}

if (import.meta.main) {
  main();
}