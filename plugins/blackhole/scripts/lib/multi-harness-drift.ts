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
 * The plugins directory of the Claude config directory: `claudeConfigDir`, else `<homeDir>/.claude`
 * (an empty string counts as absent). The readers never look at the environment, so a caller that
 * honours a relocated config directory passes it in, and a test home stays isolated.
 */
export const claudePluginsDir = (homeDir: string, claudeConfigDir?: string): string =>
  path.join(claudeConfigDir || path.join(homeDir, '.claude'), 'plugins');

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

/** The plugin's own version: its `.claude-plugin/plugin.json`, else its `package.json`, else the root
 * `plugin.json` an Antigravity bundle carries; null when none reads. */
export const readPluginVersion = (pluginRoot: string): string | null => {
  for (const rel of [path.join('.claude-plugin', 'plugin.json'), 'package.json', 'plugin.json']) {
    const file = path.join(pluginRoot, rel);
    try {
      const version = (readJsonFile(file, file) as { version?: unknown }).version;
      if (typeof version === 'string' && version) return version;
    } catch {
      // Try the next file.
    }
  }
  return null;
};

export type HarnessName = 'claude' | 'gemini' | 'cursor' | 'skills';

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
  /** See `claudePluginsDir`. */
  claudeConfigDir?: string;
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
  pluginsDir: string,
  repoRoot: string,
  pluginName: string,
  marketplace: string,
): ManifestReadResult => {
  const installedPath = path.join(pluginsDir, 'installed_plugins.json');
  const raw = readFile(installedPath);
  if (raw === null) return { kind: 'absent' };
  try {
    JSON.parse(raw);
  } catch {
    return { kind: 'error', detail: `could not parse installed Claude plugin manifest (${installedPath})` };
  }
  const matching = readInstalledPluginRows(readFile, installedPath, `${pluginName}@${marketplace}`).filter(
    (row) =>
      row &&
      (row.scope === 'user' || ((row.scope === 'project' || row.scope === 'local') && row.projectPath === repoRoot)),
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
 * installed Claude, Gemini, Cursor, and skills.sh plugin manifests.
 */
export const detectMultiHarnessDrift = ({
  repoRoot,
  homeDir,
  claudeConfigDir,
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
    readClaudeInstalledVersions(readFile, claudePluginsDir(homeDir, claudeConfigDir), repoRoot, pluginName, marketplace),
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

  const harnesses = [claude, gemini, cursor, skills];
  const status: MultiHarnessDriftStatus = harnesses.some((h) => h.status === 'drift')
    ? 'drift'
    : harnesses.some((h) => h.status === 'error')
      ? 'error'
      : 'ok';

  return { status, vendoredVersion, harnesses };
};
