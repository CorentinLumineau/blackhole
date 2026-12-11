import * as fs from 'fs';
import * as path from 'path';
import { readJsonFile } from './fs.ts';

export const PLUGIN_MARKETPLACE = 'blackhole-marketplace';

export type InstalledPluginRow = {
  scope?: unknown;
  projectPath?: unknown;
  installPath?: unknown;
  version?: unknown;
  gitCommitSha?: unknown;
};

/**
 * Every row `installed_plugins.json` holds under `pluginKey`; `[]` when the file is absent,
 * unreadable or malformed, or the key is missing. The one reader of those rows for this repo's
 * scripts (candidate filtering stays in `selectCandidateInstalledPluginRows`).
 */
export const readInstalledPluginRows = (
  readFile: (p: string) => string | null,
  installedPluginsPath: string,
  pluginKey: string,
): InstalledPluginRow[] => {
  const raw = readFile(installedPluginsPath);
  if (raw === null) return [];
  try {
    const rows = (JSON.parse(raw) as { plugins?: Record<string, unknown> } | null)?.plugins?.[pluginKey];
    return Array.isArray(rows) ? (rows as InstalledPluginRow[]) : [];
  } catch {
    return [];
  }
};

export type VersionTriple = [number, number, number];

/** The leading `N.N.N` of a version string; anything else (a commit hash, a number) is `null`. */
export const parseVersion = (v: unknown): VersionTriple | null => {
  const match = typeof v === 'string' ? /^(\d+)\.(\d+)\.(\d+)/.exec(v) : null;
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
};

/** Negative when `a` is older than `b`, positive when newer, 0 when equal. Both must parse. */
export const compareVersions = (a: string, b: string): number => {
  const [x, y] = [parseVersion(a), parseVersion(b)];
  if (!x || !y) throw new Error(`cannot compare versions: ${a} / ${b}`);
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
};

export type VersionCandidate = { version: string; source: string };

export type PluginVersionCheck = {
  running: string | null;
  newest: string | null;
  newest_source: string | null;
  behind: boolean;
};

/** Pure: is `running` older than the newest parseable candidate? Unknown or unparseable running is never behind. */
export const checkPluginVersion = (running: string | null, candidates: VersionCandidate[]): PluginVersionCheck => {
  const valid = candidates.filter((c) => parseVersion(c.version) !== null);
  const newest = valid.reduce<VersionCandidate | null>((best, c) => (best === null || compareVersions(c.version, best.version) > 0 ? c : best), null);
  const behind = newest !== null && parseVersion(running) !== null && compareVersions(running as string, newest.version) < 0;
  return { running, newest: newest?.version ?? null, newest_source: newest?.source ?? null, behind };
};

/** One advisory line (no newline), or `null` when the running plugin is not behind. */
export const pluginVersionWarning = (check: PluginVersionCheck): string | null =>
  check.behind
    ? `blackhole ${check.running} is running but ${check.newest} is installed (${check.newest_source}); ` +
      `update the project-scope plugin pin or run /plugin update blackhole@${PLUGIN_MARKETPLACE}, then restart`
    : null;

/** Directory names under the marketplace cache that parse as versions. */
export const listCachedVersions = (cacheDir: string, listDir: (p: string) => string[]): string[] =>
  listDir(cacheDir).filter((name) => parseVersion(name) !== null);

export const readFileOrNull = (p: string): string | null => {
  try {
    return fs.readFileSync(p, 'utf-8');
  } catch {
    return null;
  }
};

export const listDirOrEmpty = (p: string): string[] => {
  try {
    return fs.readdirSync(p, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  } catch {
    return [];
  }
};

export type PluginVersionSources = {
  homeDir: string;
  pluginName: string;
  /** The marketplace the plugin installs from; blackhole's own when omitted. */
  marketplace?: string;
  readFile?: (p: string) => string | null;
  listDir?: (p: string) => string[];
};

/** Every `~/.claude` installed row and cached version directory of one plugin, as candidates. */
export const pluginVersionCandidates = ({
  homeDir,
  pluginName,
  marketplace = PLUGIN_MARKETPLACE,
  readFile = readFileOrNull,
  listDir = listDirOrEmpty,
}: PluginVersionSources): VersionCandidate[] => {
  const pluginsDir = path.join(homeDir, '.claude', 'plugins');
  const rows = readInstalledPluginRows(readFile, path.join(pluginsDir, 'installed_plugins.json'), `${pluginName}@${marketplace}`);
  const cached = listCachedVersions(path.join(pluginsDir, 'cache', marketplace, pluginName), listDir);
  return [
    ...rows.flatMap((r) => (typeof r.version === 'string' ? [{ version: r.version, source: 'installed_plugins.json' }] : [])),
    ...cached.map((version) => ({ version, source: 'plugin cache' })),
  ];
};

/** The real-fs shell: every `~/.claude` installed row and cached version directory feeds `checkPluginVersion`. */
export const readPluginVersionCheck = ({ running, ...sources }: { running: string | null } & PluginVersionSources): PluginVersionCheck =>
  checkPluginVersion(running, pluginVersionCandidates(sources));

export const PLUGIN_UPDATE_FILE = 'plugin-update.json';

/** Sanitized host plugin install state derived from `~/.claude/plugins/installed_plugins.json` and cache dirs. */
export type HostPluginState = {
  running: string | null;
  newest: string | null;
  newest_source: string | null;
  behind: boolean;
  installed_versions: string[];
  cached_versions: string[];
  warning: string | null;
};

/**
 * Canonical sandbox-readable `.blackhole/plugin-update.json` schema.
 * Keeps all v1 release-tag fields (`version`, `refreshed_at`, `running`, `newest`, `behind`, `detail`)
 * and adds optional `host_install` populated during host runs from `pluginVersionCandidates`.
 */
export type PluginUpdateSnapshot = {
  version: 1;
  refreshed_at: string;
  running: string | null;
  newest: string | null;
  behind: boolean;
  detail: string | null;
  host_install?: HostPluginState;
};

const uniqueSortedVersions = (versions: string[]): string[] =>
  [...new Set(versions.filter((v) => parseVersion(v) !== null))].sort(compareVersions);

/** Pure: builds sanitized `HostPluginState` from `running` and candidate rows/cache versions. */
export const buildHostPluginState = (running: string | null, candidates: VersionCandidate[]): HostPluginState => {
  const check = checkPluginVersion(running, candidates);
  const installed_versions = uniqueSortedVersions(
    candidates.filter((c) => c.source === 'installed_plugins.json').map((c) => c.version),
  );
  const cached_versions = uniqueSortedVersions(
    candidates.filter((c) => c.source === 'plugin cache').map((c) => c.version),
  );
  return {
    running: check.running,
    newest: check.newest,
    newest_source: check.newest_source,
    behind: check.behind,
    installed_versions,
    cached_versions,
    warning: pluginVersionWarning(check),
  };
};

/** Real-fs shell: reads `~/.claude/plugins` candidates and builds sanitized `HostPluginState`. */
export const readHostPluginState = ({ running, ...sources }: { running: string | null } & PluginVersionSources): HostPluginState =>
  buildHostPluginState(running, pluginVersionCandidates(sources));

/** Atomically writes `.blackhole/plugin-update.json` in `campaignDir`. */
export const writePluginUpdateSnapshot = (campaignDir: string, snapshot: PluginUpdateSnapshot): void => {
  fs.mkdirSync(campaignDir, { recursive: true });
  const target = path.join(campaignDir, PLUGIN_UPDATE_FILE);
  const tmp = `${target}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(snapshot, null, 2)}\n`);
  fs.renameSync(tmp, target);
};

/** Reads `.blackhole/plugin-update.json` from `campaignDir`, or `null` when absent or malformed. */
export const readPluginUpdateSnapshot = (campaignDir: string): PluginUpdateSnapshot | null => {
  const file = path.join(campaignDir, PLUGIN_UPDATE_FILE);
  const raw = readFileOrNull(file);
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<PluginUpdateSnapshot>;
    if (parsed.version !== 1 || typeof parsed.refreshed_at !== 'string' || typeof parsed.behind !== 'boolean') return null;
    return parsed as PluginUpdateSnapshot;
  } catch {
    return null;
  }
};

/**
 * Refreshes `.blackhole/plugin-update.json` during host runs with sanitized `~/.claude` install
 * state while preserving any existing release-tag fields (`newest`, `detail`).
 */
export const refreshHostPluginSnapshot = (
  campaignDir: string,
  sources: { running: string | null } & PluginVersionSources,
  now: Date = new Date(),
): PluginUpdateSnapshot => {
  const existing = readPluginUpdateSnapshot(campaignDir);
  const hostInstall = readHostPluginState(sources);
  const hasReleaseWarning = Boolean(existing?.detail?.startsWith('update available:'));
  const releaseDetail = hasReleaseWarning ? (existing?.detail ?? null) : null;
  const releaseNewest = hasReleaseWarning ? (existing?.newest ?? null) : null;
  const snapshot: PluginUpdateSnapshot = {
    version: 1,
    refreshed_at: now.toISOString(),
    running: hostInstall.running ?? existing?.running ?? null,
    newest: releaseNewest ?? hostInstall.newest,
    behind: hasReleaseWarning || hostInstall.behind,
    detail: releaseDetail ?? hostInstall.warning,
    host_install: hostInstall,
  };
  writePluginUpdateSnapshot(campaignDir, snapshot);
  return snapshot;
};

/** The plugin's own version: its `.claude-plugin/plugin.json`, else its `package.json`; null when neither reads. */
export const readPluginVersion = (pluginRoot: string): string | null => {
  for (const file of [path.join(pluginRoot, '.claude-plugin', 'plugin.json'), path.join(pluginRoot, 'package.json')]) {
    try {
      const version = (readJsonFile(file, file) as { version?: unknown }).version;
      if (typeof version === 'string' && version) return version;
    } catch {
      // Try the next file.
    }
  }
  return null;
};
