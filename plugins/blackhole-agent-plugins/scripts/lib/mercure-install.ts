import * as path from 'path';
import { compareVersions, parseVersion, readFileOrNull, readInstalledPluginRows } from './plugin-drift.ts';
import { claudeConfigDir } from './rate-limit-cache.ts';

const MERCURE_KEYS = ['mercure@mercure', 'mercure@mercure-beta'];

/** `enabledPlugins` of the user settings, then the project's, then its local ones; a later file overrides an earlier one. */
const enabledPlugins = (repoRoot: string, configDir: string): Record<string, unknown> => {
  const files = [path.join(configDir, 'settings.json'), path.join(repoRoot, '.claude', 'settings.json'), path.join(repoRoot, '.claude', 'settings.local.json')];
  return Object.assign({}, ...files.map((file) => {
    try {
      return (JSON.parse(readFileOrNull(file) ?? '{}') as { enabledPlugins?: Record<string, unknown> } | null)?.enabledPlugins ?? {};
    } catch {
      return {};
    }
  }));
};

const covers = (projectPath: string, repoRoot: string): boolean => {
  const rel = path.relative(projectPath, repoRoot);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

/**
 * Install directory of the mercure this repo's sessions run, or `null` when none is active: an
 * installed row that no settings file disables and that is not pinned to another project. A row pinned
 * to this repo wins over a user-wide one, then the newest version. A cached version with no installed
 * row is a leftover, never an install.
 */
export const activeMercureRoot = (repoRoot: string, env: NodeJS.ProcessEnv = process.env): string | null => {
  const configDir = claudeConfigDir(env);
  const enabled = enabledPlugins(repoRoot, configDir);
  const version = (v: unknown): string => (parseVersion(v) ? (v as string) : '0.0.0');
  const rows = MERCURE_KEYS.filter((key) => enabled[key] !== false)
    .flatMap((key) => readInstalledPluginRows(readFileOrNull, path.join(configDir, 'plugins', 'installed_plugins.json'), key))
    .flatMap((r) => (typeof r.installPath === 'string' ? [{ root: r.installPath, version: version(r.version), project: typeof r.projectPath === 'string' ? r.projectPath : null }] : []))
    .filter((r) => r.project === null || covers(r.project, repoRoot))
    .sort((a, b) => Number(b.project !== null) - Number(a.project !== null) || compareVersions(b.version, a.version));
  return rows[0]?.root ?? null;
};
