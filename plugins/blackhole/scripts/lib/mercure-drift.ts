import * as path from 'path';
import { REVIEWED_MERCURE } from './mercure-compat.ts';
import { checkPluginVersion, parseVersion, pluginVersionCandidates, readPluginVersion, type VersionCandidate } from './plugin-drift.ts';

const MERCURE = 'mercure';

/** `major.minor` of a version string, or null when it does not parse. */
export const mercureMinor = (version: string | null): string | null => {
  const parsed = parseVersion(version);
  return parsed ? `${parsed[0]}.${parsed[1]}` : null;
};

/**
 * True only when `installed` is a strictly newer `major.minor` than `reviewed`. Patch-only, equal,
 * older, missing and unparsable versions are all false: the signal is advisory and must not cry wolf.
 */
export const mercureDrift = (reviewed: string, installed: string | null): boolean => {
  const [r, i] = [parseVersion(reviewed), parseVersion(installed)];
  return r !== null && i !== null && (i[0] - r[0] || i[1] - r[1]) > 0;
};

export type InstalledMercureSources = {
  homeDir: string;
  /** See `claudePluginsDir`. */
  claudeConfigDir?: string;
  readFile?: (p: string) => string | null;
  listDir?: (p: string) => string[];
};

/**
 * The newest mercure version installed on this machine: the Claude `installed_plugins.json` row,
 * its plugin cache directories and the Cursor local plugin. Null when none is installed or readable.
 */
export const readInstalledMercure = ({ homeDir, claudeConfigDir, readFile, listDir }: InstalledMercureSources): string | null => {
  const cursorVersion = readPluginVersion(path.join(homeDir, '.cursor', 'plugins', 'local', MERCURE));
  const cursor: VersionCandidate[] = cursorVersion ? [{ version: cursorVersion, source: 'cursor local plugin' }] : [];
  const claude = pluginVersionCandidates({ homeDir, claudeConfigDir, pluginName: MERCURE, marketplace: MERCURE, readFile, listDir });
  return checkPluginVersion(null, [...claude, ...cursor]).newest;
};

/** What `run-context.json` records under `companions.mercure`. */
export type MercureCompanion = { installed: string | null; reviewed: string; unreviewed: boolean };

export const mercureCompanion = (installed: string | null, reviewed: string = REVIEWED_MERCURE.version): MercureCompanion => ({
  installed,
  reviewed,
  unreviewed: mercureDrift(reviewed, installed),
});

/** One advisory line (no newline), or null when the installed mercure is not an unreviewed minor. */
export const mercureDriftWarning = (companion: MercureCompanion): string | null =>
  companion.unreviewed
    ? `mercure ${companion.installed} is installed but blackhole was reviewed against ${companion.reviewed} ` +
      `(${REVIEWED_MERCURE.reviewed_at}); framework changes may surface as V-INT-01 ambiguous fallbacks, ` +
      'run prj-mercure-sync in the blackhole repo'
    : null;
