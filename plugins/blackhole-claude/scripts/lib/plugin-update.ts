import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { checkPluginVersion, compareVersions, parseVersion, type PluginVersionCheck } from './plugin-drift.ts';

/** `git ls-remote --tags` lines: keep `refs/tags/v*` peeled refs, drop `^{}` duplicates. */
export const parseReleaseTagVersionsFromLsRemote = (output: string): string[] => {
  const versions: string[] = [];
  for (const line of output.split('\n')) {
    const tab = line.indexOf('\t');
    if (tab < 0) continue;
    const ref = line.slice(tab + 1).trim();
    if (!ref.startsWith('refs/tags/v') || ref.endsWith('^{}')) continue;
    const version = ref.slice('refs/tags/'.length).replace(/^v/, '');
    if (parseVersion(version) !== null) versions.push(version);
  }
  return versions;
};

/** The newest semver among parsed release tags, or null when the list is empty. */
export const newestReleaseVersion = (versions: string[]): string | null =>
  versions.reduce<string | null>((best, version) => (best === null || compareVersions(version, best) > 0 ? version : best), null);

/** Fail-open: a null or empty `lsRemoteOutput` is never behind (offline / ls-remote failure). */
export const checkPluginReleaseUpdate = (running: string | null, lsRemoteOutput: string | null): PluginVersionCheck => {
  if (lsRemoteOutput === null || lsRemoteOutput === '') {
    return { running, newest: null, newest_source: null, behind: false };
  }
  const newest = newestReleaseVersion(parseReleaseTagVersionsFromLsRemote(lsRemoteOutput));
  if (newest === null) return { running, newest: null, newest_source: null, behind: false };
  return checkPluginVersion(running, [{ version: newest, source: 'origin release tag' }]);
};

const CLAUDE_UPDATE_STEP = 'run /plugin update, then /reload-plugins';

/** How the install at `pluginRoot` takes a release, told apart by its layout. */
export const pluginUpdateStep = (pluginRoot: string, homeDir: string = os.homedir()): string => {
  const has = (rel: string) => fs.existsSync(path.join(pluginRoot, rel));
  if (path.basename(pluginRoot) === '.cursor') return 'run the README § Cursor copy commands again';
  if (has('plugin.json') && !has('.claude-plugin')) return 'run git pull in the Blackhole clone (copy plugins/blackhole again if the plugin is not a link)';
  if (has('.git')) return 'run git pull in the Blackhole clone';
  const skillsDir = path.dirname(pluginRoot);
  if (path.basename(skillsDir) === 'skills') {
    // A global install sits directly in a home dot-directory (`~/.agents/skills/`).
    const global = path.dirname(path.dirname(skillsDir)) === homeDir ? ' -g' : '';
    return `run npx skills add CorentinLumineau/blackhole --skill blackhole -y${global}`;
  }
  return CLAUDE_UPDATE_STEP;
};

/** One advisory line (no newline), or `null` when the running plugin matches the newest release tag. */
export const pluginUpdateWarning = (check: PluginVersionCheck, step: string = CLAUDE_UPDATE_STEP): string | null =>
  check.behind ? `update available: ${check.running} -> ${check.newest}; ${step} at the next wave boundary` : null;