import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  checkCursorAgents,
  checkGeminiSymlinks,
  checkStaleGlobalSkill,
  EXPECTED_BC_AGENTS,
  resolveSymlinkTarget,
} from './doctor';
import { flagValues, parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { AGENT_MD_FILES } from './lib/build/facts.ts';
import { readJsonFile } from './lib/fs.ts';

export type InstallStatus = 'PASS' | 'PARTIAL' | 'FAIL' | 'NOT_INSTALLED';
export type InstallCheck = { platform: string; status: InstallStatus; detail?: string };

export type InstallVerifyOptions = {
  require?: string[];
  allowPartial?: boolean;
  allowUninstalled?: boolean;
  workspaceDir?: string;
};

export const CLAUDE_PLUGIN_KEY = 'blackhole@blackhole-marketplace';

const OWN_SYMLINK_NAME_PATTERN = /blackhole|bc-campaign|backlog-campaign/;

const NON_HARNESS_PLATFORMS = new Set(['~/.agents/skills/', 'Broken symlinks']);

const PLATFORM_ALIASES: Record<string, string> = {
  cursor: 'Cursor',
  claude: 'Claude',
  gemini: 'Gemini',
  codex: 'Codex',
  'skills.sh': 'skills.sh (global)',
  skillssh: 'skills.sh (global)',
  'skills-sh': 'skills.sh (global)',
  'skills.sh (global)': 'skills.sh (global)',
  unharnessed: 'Unharnessed',
  '~/.agents/skills/': '~/.agents/skills/',
  'agents-skills': '~/.agents/skills/',
  'broken symlinks': 'Broken symlinks',
  'broken-symlinks': 'Broken symlinks',
};

const KNOWN_CLI_FLAGS = ['require', 'allow-partial', 'allow-uninstalled', 'ci', 'workspace'];

function isBrokenSymlink(targetPath: string): string | null {
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(targetPath);
  } catch {
    return null;
  }
  if (!stat.isSymbolicLink()) return null;
  const resolved = resolveSymlinkTarget(targetPath);
  return fs.existsSync(resolved) ? null : `broken symlink ${targetPath} → ${resolved}`;
}

function isExistingDirectory(dirPath: string): boolean {
  try {
    return fs.statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

export function checkCursorRow(homeDir: string, workspaceDir?: string): InstallCheck {
  const localPluginDir = path.join(homeDir, '.cursor', 'plugins', 'local', 'blackhole');
  const brokenLocal = isBrokenSymlink(localPluginDir);
  if (brokenLocal) {
    return { platform: 'Cursor', status: 'FAIL', detail: brokenLocal };
  }

  if (fs.existsSync(localPluginDir)) {
    const agentsDir = path.join(localPluginDir, 'agents');
    if (!fs.existsSync(agentsDir)) {
      return {
        platform: 'Cursor',
        status: 'PARTIAL',
        detail: `${localPluginDir} missing agents/ directory`,
      };
    }
    const foundAgents = fs
      .readdirSync(agentsDir)
      .filter((f) => (EXPECTED_BC_AGENTS as readonly string[]).includes(f));
    const missing = EXPECTED_BC_AGENTS.filter((name) => !foundAgents.includes(name));
    if (missing.length === 0) {
      return { platform: 'Cursor', status: 'PASS' };
    }
    return {
      platform: 'Cursor',
      status: 'PARTIAL',
      detail: `${localPluginDir} has ${foundAgents.length}/${EXPECTED_BC_AGENTS.length} agents (missing: ${missing.join(', ')})`,
    };
  }

  if (workspaceDir) {
    const wsAgentsDir = path.join(workspaceDir, '.cursor', 'agents');
    const brokenWs = isBrokenSymlink(wsAgentsDir);
    if (brokenWs) {
      return { platform: 'Cursor', status: 'FAIL', detail: brokenWs };
    }
    if (fs.existsSync(wsAgentsDir)) {
      const check = checkCursorAgents(workspaceDir);
      if (check.ok) return { platform: 'Cursor', status: 'PASS' };
      return { platform: 'Cursor', status: 'PARTIAL', detail: check.detail };
    }
  }

  return { platform: 'Cursor', status: 'NOT_INSTALLED', detail: 'not installed' };
}

export function checkClaudeRow(homeDir: string): InstallCheck {
  const installedPath = path.join(homeDir, '.claude', 'plugins', 'installed_plugins.json');
  if (!fs.existsSync(installedPath)) {
    return { platform: 'Claude', status: 'NOT_INSTALLED', detail: 'not installed' };
  }

  let parsed: { plugins?: Record<string, unknown> };
  try {
    parsed = readJsonFile(installedPath, installedPath) as { plugins?: Record<string, unknown> };
  } catch (err) {
    return {
      platform: 'Claude',
      status: 'FAIL',
      detail: err instanceof Error ? err.message : 'could not read installed_plugins.json',
    };
  }

  const rows = parsed?.plugins?.[CLAUDE_PLUGIN_KEY];
  if (!Array.isArray(rows) || rows.length === 0) {
    return {
      platform: 'Claude',
      status: 'NOT_INSTALLED',
      detail: `${CLAUDE_PLUGIN_KEY} not registered in installed_plugins.json`,
    };
  }

  const installPaths = rows
    .map((row) => (row && typeof row === 'object' ? (row as { installPath?: unknown }).installPath : undefined))
    .filter((p): p is string => typeof p === 'string' && p.length > 0);

  if (installPaths.length === 0) {
    return {
      platform: 'Claude',
      status: 'PARTIAL',
      detail: `${CLAUDE_PLUGIN_KEY} entry missing installPath in installed_plugins.json`,
    };
  }

  const existing = installPaths.filter((p) => isExistingDirectory(p));
  const missing = installPaths.filter((p) => !isExistingDirectory(p));

  if (existing.length === 0) {
    return {
      platform: 'Claude',
      status: 'FAIL',
      detail: `installed plugin directory missing: ${missing.join(', ')}`,
    };
  }
  if (missing.length > 0) {
    return {
      platform: 'Claude',
      status: 'PARTIAL',
      detail: `stale installPath(s) missing on disk: ${missing.join(', ')}`,
    };
  }
  return { platform: 'Claude', status: 'PASS' };
}

export function checkGeminiRow(homeDir: string): InstallCheck {
  const currentPath = path.join(homeDir, '.gemini', 'config', 'plugins', 'blackhole');
  const legacyPathBc = path.join(homeDir, '.gemini', 'config', 'plugins', 'bc-campaign');
  const legacyPathBacklog = path.join(homeDir, '.gemini', 'config', 'plugins', 'backlog-campaign');
  const [currentCheck, legacyBcCheck, legacyBacklogCheck] = checkGeminiSymlinks([
    currentPath,
    legacyPathBc,
    legacyPathBacklog,
  ]);

  if (!currentCheck.ok) return { platform: 'Gemini', status: 'FAIL', detail: currentCheck.detail };
  if (!legacyBcCheck.ok) return { platform: 'Gemini', status: 'FAIL', detail: legacyBcCheck.detail };
  if (!legacyBacklogCheck.ok) {
    return { platform: 'Gemini', status: 'FAIL', detail: legacyBacklogCheck.detail };
  }

  if (fs.existsSync(currentPath)) return { platform: 'Gemini', status: 'PASS' };
  if (fs.existsSync(legacyPathBc)) {
    return {
      platform: 'Gemini',
      status: 'PARTIAL',
      detail: `legacy path ${legacyPathBc} — migrate to blackhole naming`,
    };
  }
  if (fs.existsSync(legacyPathBacklog)) {
    return {
      platform: 'Gemini',
      status: 'PARTIAL',
      detail: `legacy path ${legacyPathBacklog} — migrate to blackhole naming`,
    };
  }
  return { platform: 'Gemini', status: 'NOT_INSTALLED', detail: 'not installed' };
}

export function checkCodexRow(homeDir: string): InstallCheck {
  const pluginCandidates = [
    path.join(homeDir, '.codex', 'plugins', 'blackhole'),
    path.join(homeDir, '.codex', 'plugins', 'cache', 'blackhole-codex', 'blackhole'),
  ];
  const skillDir = path.join(homeDir, '.codex', 'skills', 'blackhole');

  for (const candidate of [...pluginCandidates, skillDir]) {
    const broken = isBrokenSymlink(candidate);
    if (broken) return { platform: 'Codex', status: 'FAIL', detail: broken };
  }

  for (const pluginDir of pluginCandidates) {
    if (!fs.existsSync(pluginDir)) continue;
    const hasManifest = fs.existsSync(path.join(pluginDir, '.codex-plugin', 'plugin.json'));
    const hasSkill =
      fs.existsSync(path.join(pluginDir, 'codex-skills', 'blackhole', 'SKILL.md')) ||
      fs.existsSync(path.join(pluginDir, 'skills', 'blackhole', 'SKILL.md')) ||
      fs.existsSync(path.join(pluginDir, 'SKILL.md'));
    if (hasManifest && hasSkill) return { platform: 'Codex', status: 'PASS' };
    const missing: string[] = [];
    if (!hasManifest) missing.push('.codex-plugin/plugin.json');
    if (!hasSkill) missing.push('codex-skills/blackhole/SKILL.md');
    return {
      platform: 'Codex',
      status: 'PARTIAL',
      detail: `${pluginDir} missing ${missing.join(', ')}`,
    };
  }

  if (fs.existsSync(skillDir)) {
    if (fs.existsSync(path.join(skillDir, 'SKILL.md'))) {
      return { platform: 'Codex', status: 'PASS' };
    }
    return {
      platform: 'Codex',
      status: 'PARTIAL',
      detail: `${skillDir} missing SKILL.md`,
    };
  }

  return { platform: 'Codex', status: 'NOT_INSTALLED', detail: 'not installed' };
}

export function checkSkillsShGlobalRow(homeDir: string): InstallCheck {
  const currentDir = path.join(homeDir, '.agents', 'skills', 'blackhole');
  if (fs.existsSync(currentDir)) return { platform: 'skills.sh (global)', status: 'PASS' };

  const legacyCheck = checkStaleGlobalSkill(homeDir);
  if (!legacyCheck.ok) {
    return { platform: 'skills.sh (global)', status: 'PARTIAL', detail: legacyCheck.detail };
  }
  return { platform: 'skills.sh (global)', status: 'NOT_INSTALLED', detail: 'not installed' };
}

export function checkAgentsSkillsDirRow(homeDir: string): InstallCheck {
  const dir = path.join(homeDir, '.agents', 'skills');
  if (!fs.existsSync(dir)) {
    return { platform: '~/.agents/skills/', status: 'NOT_INSTALLED', detail: 'not present' };
  }

  try {
    fs.readdirSync(dir);
    return { platform: '~/.agents/skills/', status: 'PASS' };
  } catch (err) {
    return {
      platform: '~/.agents/skills/',
      status: 'FAIL',
      detail: err instanceof Error ? err.message : 'permission error reading directory',
    };
  }
}

/** Where Unharnessed discovers user-level skills (it also reads a workspace's `.agents/skills` and `.unharnessed/skills`). */
export const UNHARNESSED_SKILL_DIRS = [['.agents', 'skills'], ['.unharnessed', 'skills']] as const;

/** Files a plugin root needs before an Unharnessed orchestrator can start workers from it. */
export const UNHARNESSED_RUNTIME_FILES = ['SKILL.md', path.join('scripts', 'unharnessed-worker.ts'), path.join('scripts', 'run-context.ts')];

/**
 * Unharnessed reads `blackhole/SKILL.md` from its skill folders, and its workers need the whole
 * plugin root beside it (agent files and scripts), not the skills.sh skill-only copy.
 */
export function checkUnharnessedRow(homeDir: string): InstallCheck {
  const platform = 'Unharnessed';
  const found = UNHARNESSED_SKILL_DIRS.map((parts) => path.join(homeDir, ...parts, 'blackhole')).filter((dir) => fs.existsSync(dir));
  if (found.length === 0) return { platform, status: 'NOT_INSTALLED', detail: 'not installed' };
  const problems: string[] = [];
  for (const dir of found) {
    const missing = UNHARNESSED_RUNTIME_FILES.filter((rel) => !fs.existsSync(path.join(dir, rel)));
    const agentsDir = path.join(dir, 'agents');
    const agentCount = fs.existsSync(agentsDir) ? fs.readdirSync(agentsDir).filter((f) => AGENT_MD_FILES.has(f)).length : 0;
    if (agentCount < AGENT_MD_FILES.size) missing.push(`agents/ (${agentCount}/${AGENT_MD_FILES.size})`);
    if (missing.length) problems.push(`${dir} lacks ${missing.join(', ')}`);
  }
  if (problems.length === 0) return { platform, status: 'PASS' };
  return {
    platform,
    status: 'PARTIAL',
    detail: `${problems.join('; ')} — workers cannot start; symlink a blackhole clone there instead (README § Unharnessed)`,
  };
}

export function checkBrokenSymlinksRow(scanDirs: string[]): InstallCheck {
  const ownBroken: string[] = [];
  const otherBroken: string[] = [];
  const readErrors: string[] = [];
  let scannedAnyDir = false;

  for (const dir of scanDirs) {
    if (!fs.existsSync(dir)) continue;
    scannedAnyDir = true;

    let entries: string[];
    try {
      entries = fs.readdirSync(dir);
    } catch (err) {
      readErrors.push(`${dir}: ${err instanceof Error ? err.message : 'permission error'}`);
      continue;
    }

    for (const entry of entries) {
      const entryPath = path.join(dir, entry);
      let stat: fs.Stats;
      try {
        stat = fs.lstatSync(entryPath);
      } catch {
        continue;
      }
      if (!stat.isSymbolicLink()) continue;

      const resolved = resolveSymlinkTarget(entryPath);
      if (fs.existsSync(resolved)) continue;

      if (OWN_SYMLINK_NAME_PATTERN.test(entry)) {
        ownBroken.push(entryPath);
      } else {
        otherBroken.push(entryPath);
      }
    }
  }

  if (readErrors.length > 0) {
    return {
      platform: 'Broken symlinks',
      status: 'FAIL',
      detail: `could not scan directory: ${readErrors.join('; ')}`,
    };
  }
  if (ownBroken.length > 0) {
    return {
      platform: 'Broken symlinks',
      status: 'FAIL',
      detail: `broken blackhole symlink(s): ${ownBroken.join(', ')}`,
    };
  }
  if (otherBroken.length > 0) {
    return {
      platform: 'Broken symlinks',
      status: 'PARTIAL',
      detail: `unrelated broken symlink(s) nearby: ${otherBroken.join(', ')}`,
    };
  }
  if (!scannedAnyDir) {
    return {
      platform: 'Broken symlinks',
      status: 'NOT_INSTALLED',
      detail: 'no harness directories present',
    };
  }
  return { platform: 'Broken symlinks', status: 'PASS' };
}

export function runInstallChecks(homeDir: string, options: Pick<InstallVerifyOptions, 'workspaceDir'> = {}): InstallCheck[] {
  return [
    checkCursorRow(homeDir, options.workspaceDir),
    checkClaudeRow(homeDir),
    checkGeminiRow(homeDir),
    checkCodexRow(homeDir),
    checkSkillsShGlobalRow(homeDir),
    checkAgentsSkillsDirRow(homeDir),
    checkUnharnessedRow(homeDir),
    checkBrokenSymlinksRow([
      path.join(homeDir, '.cursor', 'plugins', 'local'),
      path.join(homeDir, '.codex', 'plugins'),
      path.join(homeDir, '.codex', 'skills'),
      path.join(homeDir, '.gemini', 'config', 'plugins'),
      path.join(homeDir, '.agents', 'skills'),
      path.join(homeDir, '.unharnessed', 'skills'),
    ]),
  ];
}

export function resolvePlatformName(input: string): string | null {
  const normalized = input.trim().toLowerCase();
  return PLATFORM_ALIASES[normalized] ?? null;
}

export function parseInstallVerifyArgs(argv: string[]): {
  options: InstallVerifyOptions;
  error?: string;
} {
  const cleaned = argv.filter((arg) => arg !== '--');
  const flags = parseFlags(cleaned);
  const unknown = unknownFlagKeys(flags, KNOWN_CLI_FLAGS);
  if (unknown.length > 0) {
    return {
      options: {},
      error: `unknown flag(s): ${unknown.map((k) => `--${k}`).join(', ')}`,
    };
  }

  const required = flagValues(cleaned, 'require');
  if (flags.require === true && required.length === 0) {
    return { options: {}, error: '--require requires a platform name (e.g. --require claude)' };
  }

  for (const platform of required) {
    if (!resolvePlatformName(platform)) {
      return {
        options: {},
        error: `unknown platform for --require: ${platform} (valid: cursor, claude, gemini, codex, skills.sh, unharnessed)`,
      };
    }
  }

  if (flags.workspace === true) {
    return { options: {}, error: '--workspace requires a directory path' };
  }

  return {
    options: {
      require: required,
      allowPartial: flags['allow-partial'] === true,
      allowUninstalled: flags['allow-uninstalled'] === true || flags.ci === true,
      workspaceDir: typeof flags.workspace === 'string' ? flags.workspace : undefined,
    },
  };
}

export function exitCodeFromInstallChecks(
  checks: InstallCheck[],
  options: InstallVerifyOptions = {},
): number {
  if (checks.some((c) => c.status === 'FAIL')) return 1;
  if (!options.allowPartial && checks.some((c) => c.status === 'PARTIAL')) return 1;

  const required = options.require ?? [];
  for (const req of required) {
    const canonical = resolvePlatformName(req);
    const match = canonical ? checks.find((c) => c.platform === canonical) : undefined;
    if (!match || match.status !== 'PASS') return 1;
  }

  if (!options.allowUninstalled) {
    const hasInstalledHarness = checks.some(
      (c) => !NON_HARNESS_PLATFORMS.has(c.platform) && c.status === 'PASS',
    );
    if (!hasInstalledHarness) return 1;
  }

  return 0;
}

function statusIcon(status: InstallStatus): string {
  if (status === 'PASS') return '✓';
  if (status === 'PARTIAL') return '⚠';
  if (status === 'NOT_INSTALLED') return '○';
  return '✗';
}

function printRow(check: InstallCheck): void {
  const label = check.platform.padEnd(20);
  console.log(`  ${statusIcon(check.status)} ${label} ${check.status}${check.detail ? ` — ${check.detail}` : ''}`);
}

function main(): void {
  const parsed = parseInstallVerifyArgs(process.argv.slice(2));
  if (parsed.error) {
    console.error(`Error: ${parsed.error}`);
    console.error(
      'Usage: bun run install:verify [--require <platform>]... [--allow-partial] [--allow-uninstalled|--ci] [--workspace <dir>]',
    );
    process.exit(1);
  }

  const { options } = parsed;
  console.log('blackhole install:verify\n');

  const homeDir = os.homedir();
  const checks = runInstallChecks(homeDir, { workspaceDir: options.workspaceDir });

  for (const check of checks) {
    printRow(check);
  }

  const passCount = checks.filter((c) => c.status === 'PASS').length;
  const partialCount = checks.filter((c) => c.status === 'PARTIAL').length;
  const failCount = checks.filter((c) => c.status === 'FAIL').length;
  const notInstalledCount = checks.filter((c) => c.status === 'NOT_INSTALLED').length;

  console.log(`\n${passCount} PASS, ${partialCount} PARTIAL, ${failCount} FAIL, ${notInstalledCount} NOT_INSTALLED`);

  const exitCode = exitCodeFromInstallChecks(checks, options);
  if (exitCode !== 0 && !options.allowUninstalled) {
    const hasInstalledHarness = checks.some(
      (c) => !NON_HARNESS_PLATFORMS.has(c.platform) && c.status === 'PASS',
    );
    if (!hasInstalledHarness && failCount === 0 && partialCount === 0) {
      console.error(
        'No Blackhole harness installs detected. Install a harness (see README.md § Installation Paths) or pass --allow-uninstalled in CI.',
      );
    }
  }

  process.exit(exitCode);
}

if (import.meta.main) {
  main();
}
