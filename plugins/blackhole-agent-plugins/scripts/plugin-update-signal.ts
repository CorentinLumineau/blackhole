import * as fs from 'fs';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { parseFlags } from './lib/argv-flags.ts';
import { readPluginVersion } from './lib/plugin-drift.ts';
import { checkPluginReleaseUpdate, pluginUpdateWarning } from './lib/plugin-update.ts';
import { root } from './checks/check-utils.ts';

// ADR-063 M10 — advisory release-tag signal beside local install drift; refreshed each orchestrator turn.

export type PluginUpdateSignal = {
  version: 1;
  refreshed_at: string;
  running: string | null;
  newest: string | null;
  behind: boolean;
  detail: string | null;
};

export type LsRemoteTags = (pluginRepoRoot: string) => string | null;

export const LS_REMOTE_TAGS_TIMEOUT_MS = 5000;

export const defaultLsRemoteTags: LsRemoteTags = (pluginRepoRoot) => {
  const res = spawnSync('git', ['-C', pluginRepoRoot, 'ls-remote', '--tags', 'origin'], {
    encoding: 'utf-8',
    timeout: LS_REMOTE_TAGS_TIMEOUT_MS,
  });
  if (res.error || res.status !== 0) return null;
  return typeof res.stdout === 'string' ? res.stdout : '';
};

export const buildPluginUpdateSignal = (
  running: string | null,
  lsRemoteOutput: string | null,
  now: Date = new Date(),
): PluginUpdateSignal => {
  const check = checkPluginReleaseUpdate(running, lsRemoteOutput);
  return {
    version: 1,
    refreshed_at: now.toISOString(),
    running: check.running,
    newest: check.newest,
    behind: check.behind,
    detail: pluginUpdateWarning(check),
  };
};

export const writePluginUpdateSignalAtomic = (campaignDir: string, signal: PluginUpdateSignal): void => {
  fs.mkdirSync(campaignDir, { recursive: true });
  const target = path.join(campaignDir, 'plugin-update.json');
  const tmp = `${target}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(signal, null, 2)}\n`);
  fs.renameSync(tmp, target);
};

export const resolvePluginRepoRoot = (argv: string[], ownRoot: string): string => {
  const value = parseFlags(argv)['plugin-root'];
  if (value === undefined) return ownRoot;
  if (typeof value !== 'string') throw new Error('--plugin-root requires a directory path');
  const resolved = path.resolve(value);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
    throw new Error(`--plugin-root is not an existing directory: ${resolved}`);
  }
  return resolved;
};

export const runPluginUpdateSignal = (
  campaignDir: string,
  pluginRepoRoot: string,
  deps: { lsRemoteTags: LsRemoteTags } = { lsRemoteTags: defaultLsRemoteTags },
): PluginUpdateSignal => {
  const running = readPluginVersion(pluginRepoRoot);
  const signal = buildPluginUpdateSignal(running, deps.lsRemoteTags(pluginRepoRoot));
  writePluginUpdateSignalAtomic(campaignDir, signal);
  return signal;
};

/** The advisory line from `.blackhole/plugin-update.json`, or null when absent, unreadable, or up to date. */
export const readPluginUpdateDetail = (campaignDir: string): string | null => {
  const file = path.join(campaignDir, 'plugin-update.json');
  try {
    if (!fs.existsSync(file)) return null;
    const raw = fs.readFileSync(file, 'utf-8');
    const parsed = JSON.parse(raw) as { detail?: unknown };
    return typeof parsed.detail === 'string' && parsed.detail ? parsed.detail : null;
  } catch {
    return null;
  }
};

function main(): void {
  let pluginRepoRoot: string;
  try {
    pluginRepoRoot = resolvePluginRepoRoot(process.argv.slice(2), root);
  } catch (err) {
    console.error((err as Error).message);
    process.exit(1);
  }
  const flags = parseFlags(process.argv.slice(2));
  const campaignDir = path.resolve(typeof flags['campaign-dir'] === 'string' ? flags['campaign-dir'] : '.blackhole');
  const signal = runPluginUpdateSignal(campaignDir, pluginRepoRoot);
  if (signal.detail) console.log(signal.detail);
  else console.log(`plugin_update=current running=${signal.running ?? 'unknown'} newest=${signal.newest ?? 'unknown'}`);
}

if (import.meta.main) {
  main();
}