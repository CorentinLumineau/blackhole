import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  checkCursorAgents,
  checkGeminiSymlinks,
  checkStaleGlobalSkill,
  resolveSymlinkTarget,
} from './doctor';
import { AGENT_MD_FILES } from './lib/build/facts.ts';

const root = path.resolve(import.meta.dirname, '..');

export type InstallStatus = 'PASS' | 'PARTIAL' | 'FAIL';
export type InstallCheck = { platform: string; status: InstallStatus; detail?: string };

const OWN_SYMLINK_NAME_PATTERN = /blackhole|bc-campaign|backlog-campaign/;

export function checkCursorRow(repoRoot: string): InstallCheck {
  const check = checkCursorAgents(repoRoot);
  if (check.ok) return { platform: 'Cursor', status: 'PASS' };

  const agentsDir = path.join(repoRoot, '.cursor', 'agents');
  if (!fs.existsSync(agentsDir)) {
    return { platform: 'Cursor', status: 'FAIL', detail: check.detail };
  }
  return { platform: 'Cursor', status: 'PARTIAL', detail: check.detail };
}

export function checkClaudeRow(repoRoot: string): InstallCheck {
  const detail = 'repo-local build-artifact proxy — not a true workstation-wide Claude install check';
  const hasMarketplace = fs.existsSync(path.join(repoRoot, '.claude-plugin', 'marketplace.json'));

  const agentsDir = path.join(repoRoot, '.claude', 'agents');
  const hasBcAgent =
    fs.existsSync(agentsDir) &&
    fs.readdirSync(agentsDir).some((f) => AGENT_MD_FILES.has(f));

  if (hasMarketplace && hasBcAgent) return { platform: 'Claude', status: 'PASS', detail };
  if (hasMarketplace || hasBcAgent) return { platform: 'Claude', status: 'PARTIAL', detail };
  return { platform: 'Claude', status: 'FAIL', detail };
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
  return { platform: 'Gemini', status: 'PASS', detail: 'not installed' };
}

export function checkSkillsShGlobalRow(homeDir: string): InstallCheck {
  const currentDir = path.join(homeDir, '.agents', 'skills', 'blackhole');
  if (fs.existsSync(currentDir)) return { platform: 'skills.sh (global)', status: 'PASS' };

  const legacyCheck = checkStaleGlobalSkill(homeDir);
  if (!legacyCheck.ok) {
    return { platform: 'skills.sh (global)', status: 'PARTIAL', detail: legacyCheck.detail };
  }
  return { platform: 'skills.sh (global)', status: 'PASS', detail: 'not installed' };
}

export function checkAgentsSkillsDirRow(homeDir: string): InstallCheck {
  const dir = path.join(homeDir, '.agents', 'skills');
  if (!fs.existsSync(dir)) {
    return { platform: '~/.agents/skills/', status: 'PASS', detail: 'not present' };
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
  if (found.length === 0) return { platform, status: 'PASS', detail: 'not installed' };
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
  const unreadableDirs: string[] = [];

  for (const dir of scanDirs) {
    if (!fs.existsSync(dir)) continue;

    let entries: string[];
    try {
      entries = fs.readdirSync(dir);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue;
      unreadableDirs.push(`${dir} (${err instanceof Error ? err.message : 'unreadable directory'})`);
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

      let resolved: string;
      try {
        resolved = resolveSymlinkTarget(entryPath);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue;
        unreadableDirs.push(`${entryPath} (${err instanceof Error ? err.message : 'unreadable symlink'})`);
        continue;
      }
      if (fs.existsSync(resolved)) continue;

      if (OWN_SYMLINK_NAME_PATTERN.test(entry)) {
        ownBroken.push(entryPath);
      } else {
        otherBroken.push(entryPath);
      }
    }
  }

  if (ownBroken.length > 0) {
    const details = [`broken blackhole symlink(s): ${ownBroken.join(', ')}`];
    if (unreadableDirs.length > 0) details.push(`could not scan: ${unreadableDirs.join(', ')}`);
    return {
      platform: 'Broken symlinks',
      status: 'FAIL',
      detail: details.join('; '),
    };
  }
  if (otherBroken.length > 0 || unreadableDirs.length > 0) {
    const details: string[] = [];
    if (otherBroken.length > 0) {
      details.push(`unrelated broken symlink(s) nearby: ${otherBroken.join(', ')}`);
    }
    if (unreadableDirs.length > 0) {
      details.push(`could not scan: ${unreadableDirs.join(', ')}`);
    }
    return {
      platform: 'Broken symlinks',
      status: 'PARTIAL',
      detail: details.join('; '),
    };
  }
  return { platform: 'Broken symlinks', status: 'PASS' };
}

export function runInstallChecks(repoRoot: string, homeDir: string): InstallCheck[] {
  return [
    checkCursorRow(repoRoot),
    checkClaudeRow(repoRoot),
    checkGeminiRow(homeDir),
    checkSkillsShGlobalRow(homeDir),
    checkAgentsSkillsDirRow(homeDir),
    checkUnharnessedRow(homeDir),
    checkBrokenSymlinksRow([
      path.join(homeDir, '.gemini', 'config', 'plugins'),
      path.join(homeDir, '.agents', 'skills'),
      path.join(homeDir, '.unharnessed', 'skills'),
    ]),
  ];
}

export function exitCodeFromInstallChecks(checks: InstallCheck[]): number {
  return checks.some((c) => c.status === 'FAIL') ? 1 : 0;
}

function statusIcon(status: InstallStatus): string {
  if (status === 'PASS') return '✓';
  if (status === 'PARTIAL') return '⚠';
  return '✗';
}

function printRow(check: InstallCheck): void {
  const label = check.platform.padEnd(20);
  console.log(`  ${statusIcon(check.status)} ${label} ${check.status}${check.detail ? ` — ${check.detail}` : ''}`);
}

function main(): void {
  console.log('blackhole install:verify\n');

  const homeDir = os.homedir();
  const checks = runInstallChecks(root, homeDir);

  for (const check of checks) {
    printRow(check);
  }

  const passCount = checks.filter((c) => c.status === 'PASS').length;
  const partialCount = checks.filter((c) => c.status === 'PARTIAL').length;
  const failCount = checks.filter((c) => c.status === 'FAIL').length;

  console.log(`\n${passCount} PASS, ${partialCount} PARTIAL, ${failCount} FAIL`);

  process.exit(exitCodeFromInstallChecks(checks));
}

if (import.meta.main) {
  main();
}
