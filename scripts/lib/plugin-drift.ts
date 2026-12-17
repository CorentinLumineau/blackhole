import * as fs from 'fs';
import * as path from 'path';
import { readJsonFile, writeJsonAtomic } from './fs.ts';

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
  writeJsonAtomic(path.join(campaignDir, PLUGIN_UPDATE_FILE), snapshot, { ensureDir: true });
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

export type HarnessName = 'claude' | 'gemini' | 'cursor' | 'codex' | 'skills';

export type HarnessDriftStatus = 'match' | 'drift' | 'skip' | 'error';

export type HarnessDriftResult = {
  harness: HarnessName;
  status: HarnessDriftStatus;
  installedVersions: string[];
  mismatchedVersions: string[];
  detail?: string;
};

export type MultiHarnessDriftStatus = 'ok' | 'drift' | 'uninitialized-submodule' | 'not-vendored' | 'error';

export type MultiHarnessDriftReport = {
  status: MultiHarnessDriftStatus;
  vendoredVersion: string | null;
  harnesses: HarnessDriftResult[];
  detail?: string;
};

export type MultiHarnessDriftSources = {
  repoRoot: string;
  homeDir: string;
  pluginName?: string;
  marketplace?: string;
  readFile?: (p: string) => string | null;
  listDir?: (p: string) => string[];
  brokenSymlinkTarget?: (p: string) => string | null;
};

const HARNESS_LABELS: Record<HarnessName, string> = {
  claude: 'Claude',
  gemini: 'Gemini',
  cursor: 'Cursor',
  codex: 'Codex',
  skills: 'skills.sh',
};

/**
 * Returns the resolved target path when `linkPath` is a broken symlink, or `null` when absent,
 * not a symlink, or pointing at an existing target.
 */
export const brokenSymlinkTargetOrNull = (linkPath: string): string | null => {
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(linkPath);
  } catch {
    return null;
  }
  if (!stat.isSymbolicLink()) return null;
  const target = fs.readlinkSync(linkPath);
  const resolved = path.isAbsolute(target) ? target : path.resolve(path.dirname(linkPath), target);
  return fs.existsSync(resolved) ? null : resolved;
};

const isPresentOrUnreadableOnDisk = (p: string): boolean => {
  try {
    fs.lstatSync(p);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    return code !== 'ENOENT' && code !== 'ENOTDIR';
  }
};

const CODEX_MARKETPLACE = 'blackhole-codex';

/** True when `.gitmodules` declares a submodule at `vendor/blackhole`. */
export const declaresBlackholeSubmodule = (gitmodulesContent: string): boolean => {
  for (const line of gitmodulesContent.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith(';')) continue;
    const match = /^path\s*=\s*(.+)$/.exec(trimmed);
    if (!match) continue;
    const value = match[1].trim().replace(/^["']|["']$/g, '').replace(/\/+$/, '');
    if (value === 'vendor/blackhole') return true;
  }
  return false;
};

type ManifestReadResult =
  | { kind: 'absent' }
  | { kind: 'ok'; versions: string[] }
  | { kind: 'error'; detail: string };

const readSingleManifestVersion = (
  readFile: (p: string) => string | null,
  manifestPath: string,
  label: string,
  symlinkRoots: string[] = [],
  brokenSymlinkTarget: (p: string) => string | null = () => null,
  isUnreadablePresentFile: (p: string) => boolean = () => false,
): ManifestReadResult => {
  const raw = readFile(manifestPath);
  if (raw === null) {
    for (const candidate of [...symlinkRoots, manifestPath]) {
      const brokenTarget = brokenSymlinkTarget(candidate);
      if (brokenTarget !== null) {
        return { kind: 'error', detail: `broken ${label} plugin symlink ${candidate} → ${brokenTarget}` };
      }
    }
    if (isUnreadablePresentFile(manifestPath)) {
      return { kind: 'error', detail: `could not read installed ${label} plugin manifest (${manifestPath})` };
    }
    return { kind: 'absent' };
  }
  try {
    const parsed = JSON.parse(raw) as { version?: unknown } | null;
    if (typeof parsed?.version === 'string' && parsed.version.length > 0) {
      return { kind: 'ok', versions: [parsed.version] };
    }
    return { kind: 'error', detail: `missing version in installed ${label} plugin manifest (${manifestPath})` };
  } catch {
    return { kind: 'error', detail: `could not parse installed ${label} plugin manifest (${manifestPath})` };
  }
};

const readClaudeInstalledVersions = (
  readFile: (p: string) => string | null,
  homeDir: string,
  repoRoot: string,
  pluginName: string,
  marketplace: string,
): ManifestReadResult => {
  const installedPath = path.join(homeDir, '.claude', 'plugins', 'installed_plugins.json');
  const raw = readFile(installedPath);
  if (raw === null) return { kind: 'absent' };
  try {
    JSON.parse(raw);
  } catch {
    return { kind: 'error', detail: `could not parse installed Claude plugin manifest (${installedPath})` };
  }
  const matching = readInstalledPluginRows(readFile, installedPath, `${pluginName}@${marketplace}`).filter(
    (row) => row && (row.scope === 'user' || (row.scope === 'project' && row.projectPath === repoRoot)),
  );
  if (matching.length === 0) return { kind: 'absent' };
  const versions = Array.from(
    new Set(matching.map((row) => row.version).filter((v): v is string => typeof v === 'string' && v.length > 0)),
  );
  if (versions.length === 0) {
    return { kind: 'error', detail: `missing version in installed Claude plugin manifest (${installedPath})` };
  }
  return { kind: 'ok', versions };
};

/**
 * Versions across candidate manifest paths: the first non-absent group wins (direct installs
 * before cache copies); a malformed manifest anywhere in a group is an error.
 */
const readFirstPresentManifestGroup = (
  readFile: (p: string) => string | null,
  label: string,
  groups: string[][],
): ManifestReadResult => {
  for (const group of groups) {
    const versions: string[] = [];
    for (const manifestPath of group) {
      const result = readSingleManifestVersion(readFile, manifestPath, label);
      if (result.kind === 'error') return result;
      if (result.kind === 'ok') versions.push(...result.versions);
    }
    if (versions.length > 0) return { kind: 'ok', versions: Array.from(new Set(versions)) };
  }
  return { kind: 'absent' };
};

/**
 * Cursor layout observed on a real install: the marketplace cache keeps one directory per
 * commit under `~/.cursor/plugins/cache/<marketplace>/<plugin>/<sha>/` whose manifest is
 * `.claude-plugin/plugin.json` (or `.cursor-plugin/plugin.json`); a hand-linked copy lives
 * under `~/.cursor/plugins/local/<plugin>/`.
 */
const readCursorInstalledVersions = (
  readFile: (p: string) => string | null,
  listDir: (p: string) => string[],
  homeDir: string,
  pluginName: string,
  marketplace: string,
): ManifestReadResult => {
  const manifestDirs = ['.cursor-plugin', '.claude-plugin'];
  const localRoot = path.join(homeDir, '.cursor', 'plugins', 'local', pluginName);
  const cacheRoot = path.join(homeDir, '.cursor', 'plugins', 'cache', marketplace, pluginName);
  return readFirstPresentManifestGroup(readFile, 'Cursor', [
    manifestDirs.map((d) => path.join(localRoot, d, 'plugin.json')),
    listDir(cacheRoot).flatMap((entry) => manifestDirs.map((d) => path.join(cacheRoot, entry, d, 'plugin.json'))),
  ]);
};

/**
 * Codex layout is not observable on a machine without Codex, so these candidates are
 * assumptions: a miss reports `skip` (not installed), never a false drift.
 */
const readCodexInstalledVersions = (
  readFile: (p: string) => string | null,
  listDir: (p: string) => string[],
  homeDir: string,
  pluginName: string,
): ManifestReadResult => {
  const cacheRoot = path.join(homeDir, '.codex', 'plugins', 'cache', CODEX_MARKETPLACE, pluginName);
  return readFirstPresentManifestGroup(readFile, 'Codex', [
    [
      path.join(homeDir, '.codex', 'plugins', pluginName, '.codex-plugin', 'plugin.json'),
      path.join(homeDir, '.codex', 'plugins', 'local', pluginName, '.codex-plugin', 'plugin.json'),
      path.join(homeDir, '.codex', 'plugins', CODEX_MARKETPLACE, pluginName, '.codex-plugin', 'plugin.json'),
    ],
    listDir(cacheRoot).map((entry) => path.join(cacheRoot, entry, '.codex-plugin', 'plugin.json')),
  ]);
};

const evaluateHarness = (
  harness: HarnessName,
  vendoredVersion: string,
  manifest: ManifestReadResult,
): HarnessDriftResult => {
  const label = HARNESS_LABELS[harness];
  if (manifest.kind === 'absent') {
    return {
      harness,
      status: 'skip',
      installedVersions: [],
      mismatchedVersions: [],
      detail: `${label} plugin not installed`,
    };
  }
  if (manifest.kind === 'error') {
    return {
      harness,
      status: 'error',
      installedVersions: [],
      mismatchedVersions: [],
      detail: manifest.detail,
    };
  }
  const mismatchedVersions = manifest.versions.filter((v) => v !== vendoredVersion);
  if (mismatchedVersions.length > 0) {
    return {
      harness,
      status: 'drift',
      installedVersions: manifest.versions,
      mismatchedVersions,
      detail: `vendor/blackhole is ${vendoredVersion}, installed ${label} plugin is ${mismatchedVersions.join(', ')}; update one so both match`,
    };
  }
  return {
    harness,
    status: 'match',
    installedVersions: manifest.versions,
    mismatchedVersions: [],
    detail: vendoredVersion,
  };
};

/**
 * Pure multi-harness plugin drift detector comparing `vendor/blackhole/package.json` against
 * installed Claude, Gemini, Cursor, Codex, and skills.sh plugin manifests.
 */
export const detectMultiHarnessDrift = ({
  repoRoot,
  homeDir,
  pluginName = 'blackhole',
  marketplace = PLUGIN_MARKETPLACE,
  readFile = readFileOrNull,
  listDir = listDirOrEmpty,
  brokenSymlinkTarget,
}: MultiHarnessDriftSources): MultiHarnessDriftReport => {
  const vendoredPkgPath = path.join(repoRoot, 'vendor', 'blackhole', 'package.json');
  const rawVendored = readFile(vendoredPkgPath);
  if (rawVendored === null) {
    const gitmodules = readFile(path.join(repoRoot, '.gitmodules'));
    if (gitmodules !== null && declaresBlackholeSubmodule(gitmodules)) {
      return {
        status: 'uninitialized-submodule',
        vendoredVersion: null,
        harnesses: [],
        detail:
          'vendor/blackhole is declared in .gitmodules but vendor/blackhole/package.json is missing — run `git submodule update --init vendor/blackhole`',
      };
    }
    return {
      status: 'not-vendored',
      vendoredVersion: null,
      harnesses: [],
      detail: 'repository does not vendor blackhole',
    };
  }

  let vendoredVersion: string;
  try {
    const parsed = JSON.parse(rawVendored) as { version?: unknown } | null;
    if (typeof parsed?.version !== 'string' || parsed.version.length === 0) {
      return {
        status: 'error',
        vendoredVersion: null,
        harnesses: [],
        detail: 'missing version in vendor/blackhole/package.json',
      };
    }
    vendoredVersion = parsed.version;
  } catch {
    return {
      status: 'error',
      vendoredVersion: null,
      harnesses: [],
      detail: 'could not parse vendor/blackhole/package.json',
    };
  }

  const isRealFs = readFile === readFileOrNull;
  const resolveBrokenSymlink = brokenSymlinkTarget ?? (isRealFs ? brokenSymlinkTargetOrNull : () => null);
  const checkUnreadablePresentFile = isRealFs ? isPresentOrUnreadableOnDisk : () => false;

  const claude = evaluateHarness(
    'claude',
    vendoredVersion,
    readClaudeInstalledVersions(readFile, homeDir, repoRoot, pluginName, marketplace),
  );
  const geminiRoot = path.join(homeDir, '.gemini', 'config', 'plugins', pluginName);
  const gemini = evaluateHarness(
    'gemini',
    vendoredVersion,
    readSingleManifestVersion(
      readFile,
      path.join(geminiRoot, 'plugin.json'),
      'Gemini',
      [geminiRoot],
      resolveBrokenSymlink,
      checkUnreadablePresentFile,
    ),
  );
  const cursor = evaluateHarness(
    'cursor',
    vendoredVersion,
    readCursorInstalledVersions(readFile, listDir, homeDir, pluginName, marketplace),
  );
  const codex = evaluateHarness(
    'codex',
    vendoredVersion,
    readCodexInstalledVersions(readFile, listDir, homeDir, pluginName),
  );
  const skillsRoot = path.join(homeDir, '.agents', 'skills', pluginName);
  const skills = evaluateHarness(
    'skills',
    vendoredVersion,
    readSingleManifestVersion(
      readFile,
      path.join(skillsRoot, 'package.json'),
      'skills.sh',
      [skillsRoot],
      resolveBrokenSymlink,
      checkUnreadablePresentFile,
    ),
  );

  const harnesses = [claude, gemini, cursor, codex, skills];
  const status: MultiHarnessDriftStatus = harnesses.some((h) => h.status === 'drift')
    ? 'drift'
    : harnesses.some((h) => h.status === 'error')
      ? 'error'
      : 'ok';

  return { status, vendoredVersion, harnesses };
};
