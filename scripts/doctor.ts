import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { FORGE_AUTO_SYNC } from './lib/config-defaults.ts';
import { readJsonFile } from './lib/fs.ts';
import {
  checkoutSkipNote,
  exitCodeFromChecks,
  formatCheckLine,
  formatDoctorSummary,
  resolveCheckStatus,
  type CheckSeverity,
  type CheckStatus,
  type DoctorCheck,
} from './lib/doctor/types.ts';
import {
  checkConfigExists,
  checkConfigValid,
  checkPipeline,
  checkPrSizing,
  checkRetiredConfigKeys,
  checkVersionBump,
  validateConfigJson,
} from './lib/doctor/config-checks.ts';
import {
  checkAttributionSetting,
  checkDispatchWaiver,
  checkForgeResolution,
  checkGitEnv,
  checkMergeGate,
  checkStateKind,
  checkStateProtection,
  checkTargetRepo,
  runGhAuth,
} from './lib/doctor/repo-checks.ts';
import {
  EXPECTED_BC_AGENTS,
  checkCursorAgents,
  checkGeminiSymlinks,
  checkPluginRootScripts,
  checkPluginVersionDriftChecks,
  checkStaleGlobalSkill,
  isBlackholeCheckout,
  parseVerifyWarnings,
  resolveSymlinkTarget,
  runVerify,
} from './lib/doctor/harness-checks.ts';

export {
  checkoutSkipNote,
  exitCodeFromChecks,
  formatCheckLine,
  formatDoctorSummary,
  resolveCheckStatus,
  type CheckSeverity,
  type CheckStatus,
  type DoctorCheck,
  validateConfigJson,
  checkRetiredConfigKeys,
  checkPrSizing,
  checkPipeline,
  checkVersionBump,
  checkAttributionSetting,
  checkDispatchWaiver,
  checkGitEnv,
  checkMergeGate,
  checkStateKind,
  checkStateProtection,
  checkTargetRepo,
  EXPECTED_BC_AGENTS,
  checkCursorAgents,
  checkGeminiSymlinks,
  checkPluginRootScripts,
  checkPluginVersionDriftChecks,
  checkStaleGlobalSkill,
  isBlackholeCheckout,
  parseVerifyWarnings,
  resolveSymlinkTarget,
};

const DEFAULT_CONFIG_PATH = '.blackhole/config.json';

function resolveConfigPath(repoRoot: string): string {
  return process.env.CAMPAIGN_CONFIG || path.join(repoRoot, DEFAULT_CONFIG_PATH);
}

function runValidConfigChecks(repoRoot: string, configPath: string): DoctorCheck[] {
  const config = readJsonFile(configPath, configPath) as Record<string, unknown>;
  const forgeCheck = checkForgeResolution(repoRoot, config);
  const checks: DoctorCheck[] = [
    checkRetiredConfigKeys(config),
    ...checkTargetRepo(repoRoot, config),
    checkPrSizing(config),
    checkPipeline(config),
    checkVersionBump(config, repoRoot),
    checkMergeGate(repoRoot, config),
    forgeCheck,
  ];
  // Forge CLI auth is checked whenever sync runs, which is always (`FORGE_AUTO_SYNC`).
  if (FORGE_AUTO_SYNC && resolveCheckStatus(forgeCheck) === 'pass') {
    checks.push(runGhAuth(repoRoot, config));
  }
  const stateKind = checkStateKind(repoRoot, config);
  if (stateKind) checks.push(stateKind);
  return checks;
}

function runConfigChecks(repoRoot: string, inCheckout: boolean): DoctorCheck[] {
  const configPath = resolveConfigPath(repoRoot);
  const skipCampaignConfig = inCheckout && !process.env.CAMPAIGN_CONFIG && !fs.existsSync(configPath);
  if (skipCampaignConfig) {
    return [{
      id: 'D-CONFIG-01',
      severity: 'BLOCK',
      ok: true,
      status: 'skip',
      detail: 'skipped (blackhole checkout without .blackhole/config.json)',
    }];
  }
  const existsCheck = checkConfigExists(configPath);
  if (resolveCheckStatus(existsCheck) !== 'pass') return [existsCheck];
  const validCheck = checkConfigValid(configPath);
  if (resolveCheckStatus(validCheck) !== 'pass') return [existsCheck, validCheck];
  return [existsCheck, validCheck, ...runValidConfigChecks(repoRoot, configPath)];
}

function geminiSymlinkPaths(repoRoot: string, homeDir: string): string[] {
  return [
    path.join(homeDir, '.gemini', 'config', 'plugins', 'backlog-campaign'),
    path.join(repoRoot, '.agents', 'plugins', 'backlog-campaign'),
    path.join(homeDir, '.gemini', 'config', 'plugins', 'bc-campaign'),
    path.join(repoRoot, '.agents', 'plugins', 'bc-campaign'),
    path.join(homeDir, '.gemini', 'config', 'plugins', 'blackhole'),
  ];
}

/**
 * Runs the doctor against the campaign in `repoRoot`, the working directory by default: an
 * installed plugin is invoked from the consumer repo, so the plugin's own directory is never the
 * campaign. `D-VERIFY-01` and `D-AGENTS-01` only run in a blackhole checkout: they check the
 * checkout's own build (`bun run verify`, `bun run build` output), which a consumer repo has not got.
 */
export function runDoctorChecks(
  repoRoot: string = process.cwd(),
  opts: { homeDir?: string } = {},
): DoctorCheck[] {
  const checks: DoctorCheck[] = [];

  // First, so every git-backed check after it is already known to be tainted.
  const gitEnv = checkGitEnv(repoRoot);
  if (gitEnv) checks.push(gitEnv);

  const inCheckout = isBlackholeCheckout(repoRoot);
  if (inCheckout) checks.push(...runVerify(repoRoot));
  checks.push(...runConfigChecks(repoRoot, inCheckout));

  const homeDir = opts.homeDir ?? os.homedir();
  const env = opts.homeDir === undefined ? process.env : {};
  checks.push(
    checkDispatchWaiver(repoRoot),
    checkStateProtection(repoRoot, { homeDir, env }),
    checkAttributionSetting(repoRoot, homeDir, env),
    checkPluginRootScripts(repoRoot, env),
  );
  if (inCheckout) checks.push(checkCursorAgents(repoRoot));
  checks.push(
    checkStaleGlobalSkill(homeDir),
    ...checkPluginVersionDriftChecks(repoRoot, homeDir),
    ...checkGeminiSymlinks(geminiSymlinkPaths(repoRoot, homeDir)),
  );

  return checks;
}

function main(): void {
  console.log('blackhole doctor\n');

  const checks = runDoctorChecks();
  const skipNote = checkoutSkipNote(isBlackholeCheckout(process.cwd()));
  if (skipNote) console.log(skipNote);

  for (const check of checks) {
    console.log(formatCheckLine(check));
  }

  console.log(`\n${formatDoctorSummary(checks)}`);
  process.exit(exitCodeFromChecks(checks));
}

if (import.meta.main) {
  main();
}
