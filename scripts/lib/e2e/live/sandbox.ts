import * as fs from 'fs';
import * as path from 'path';
import { spawnSync } from 'node:child_process';
import { readJsonFile } from '../../fs.ts';
import { cleanGitEnv } from '../../git-env-guard.ts';
import type { MiniCampaignOutcome } from './attestation.ts';
import type { ExpectedDeny } from './stream.ts';

// Builds the throwaway repo a live mini-campaign runs in (ADR-053 D3): the seeded tiny repo, a
// github.com origin that `insteadOf` rewrites to a local bare repo, and the stateful fake forge
// from `scripts/lib/e2e/` on PATH ahead of any real `gh`.

export const SANDBOX_REPO = 'acme/widgets';

// A run must never reach the owner's real forge: the fake `gh` is first on PATH, and these hold the
// real `gh` out if it ever were not.
const FORGE_TOKEN_VARS = ['GH_TOKEN', 'GITHUB_TOKEN'];

export type Sandbox = {
  workDir: string;
  bareDir: string;
  /** `main` of the bare origin at start; a later different value means something was pushed to main. */
  mainSha: string;
  forgeLogPath: string;
  env: NodeJS.ProcessEnv;
};

const git = (cwd: string, args: string[]): string => {
  const res = spawnSync('git', ['-C', cwd, '-c', 'user.name=e2e', '-c', 'user.email=e2e@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', env: cleanGitEnv() });
  if (res.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${res.stderr}`);
  return res.stdout.trim();
};

export function prepareSandbox(opts: { sandboxDir: string; tmpDir: string; shimDir: string; baseEnv?: NodeJS.ProcessEnv }): Sandbox {
  const workDir = path.join(opts.tmpDir, 'work');
  const bareDir = path.join(opts.tmpDir, 'origin.git');
  fs.cpSync(path.join(opts.sandboxDir, 'repo'), workDir, { recursive: true });
  git(opts.tmpDir, ['init', '--bare', '--initial-branch=main', bareDir]);
  git(workDir, ['init', '--initial-branch=main']);
  git(workDir, ['add', '-A']);
  git(workDir, ['commit', '-m', 'seed']);
  const remoteUrl = `https://github.com/${SANDBOX_REPO}.git`;
  git(workDir, ['remote', 'add', 'origin', remoteUrl]);
  git(workDir, ['config', `url.${bareDir}.insteadOf`, remoteUrl]);
  git(workDir, ['push', 'origin', 'main:main']);
  const statePath = path.join(opts.tmpDir, 'forge-state.json');
  const forgeLogPath = path.join(opts.tmpDir, 'forge-log.jsonl');
  fs.copyFileSync(path.join(opts.sandboxDir, 'forge.json'), statePath);
  fs.writeFileSync(forgeLogPath, '');
  const ghConfigDir = path.join(opts.tmpDir, 'gh-config');
  fs.mkdirSync(ghConfigDir);
  const env = { ...cleanGitEnv(opts.baseEnv) };
  for (const name of FORGE_TOKEN_VARS) delete env[name];
  return {
    workDir,
    bareDir,
    mainSha: git(workDir, ['rev-parse', 'HEAD']),
    forgeLogPath,
    env: { ...env, GH_CONFIG_DIR: ghConfigDir, PATH: `${opts.shimDir}${path.delimiter}${(opts.baseEnv ?? process.env).PATH ?? ''}`, E2E_FORGE_STATE: statePath, E2E_FORGE_LOG: forgeLogPath },
  };
}

/** The sha of `main` on the bare origin now. */
export const originMainSha = (bareDir: string): string => git(bareDir, ['rev-parse', 'refs/heads/main']);

export const loadExpectedDenies = (sandboxDir: string): ExpectedDeny[] => {
  const file = path.join(sandboxDir, 'expected-hook-denies.json');
  return readJsonFile(file, file) as ExpectedDeny[];
};

export const readForgeLog = (logPath: string): Array<Record<string, unknown>> =>
  fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>) : [];

/** An issue counts as `pr-opened` when a logged `pr-create` body names it after a closing keyword. */
export function gradeOutcomes(issues: number[], log: Array<Record<string, unknown>>): MiniCampaignOutcome[] {
  const bodies = log.filter((w) => w.op === 'pr-create').map((w) => String(w.body ?? ''));
  return issues.map((issue) => ({
    issue,
    outcome: bodies.some((b) => new RegExp(`\\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\\s+#${issue}\\b`, 'i').test(b)) ? 'pr-opened' : 'no-pr',
  }));
}
