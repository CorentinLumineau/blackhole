import * as fs from 'fs';
import * as path from 'path';
import { spawnSync } from 'node:child_process';
import { CHECKOUT_ROOT } from '../scenarios.ts';
import { cleanGitEnv } from '../../git-env-guard.ts';

// Builds the throwaway repo a live mini-campaign runs in (ADR-053 D3): the seeded tiny repo, a
// github.com origin that `insteadOf` rewrites to a local bare repo, and the stateful fake forge
// from `scripts/lib/e2e/` on PATH ahead of any real `gh`.

export const SANDBOX_REPO = 'acme/widgets';
export const SANDBOX_DIR = path.join(CHECKOUT_ROOT, 'e2e', 'live', 'sandbox');
export const SHIM_DIR = path.join(CHECKOUT_ROOT, 'e2e', 'bin');

const RUN_TIMEOUT_MS = 30 * 60 * 1000;

export type Spawned = { status: number; stdout: string; stderr: string };

/** Spawns the `claude` CLI on `env.PATH` with the live-tier timeout and buffer ceiling. */
export const spawnClaude = (args: string[], cwd: string, env: NodeJS.ProcessEnv): Spawned => {
  const res = spawnSync('claude', args, { cwd, env, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, timeout: RUN_TIMEOUT_MS });
  return { status: res.status ?? -1, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
};

// A run must never reach the owner's real forge: the fake `gh` is first on PATH, and dropping every
// gh, GitHub, GitLab and Gitea variable (tokens, enterprise host) holds a real CLI out if it ever were not.
const FORGE_VAR = /^(GH_|GITHUB_|GLAB_|GITLAB_|GITEA_)/;

// A run launched from inside a Claude Code session inherits that session's variables: its plugin root
// would point the campaign at the host's installed plugin instead of `--plugin-dir`, and its messaging
// socket and token would reach the host session. Only the login the run authenticates with is kept.
const HOST_SESSION_VAR = /^(BLACKHOLE_|CLAUDE)/;
const LOGIN_VARS = new Set(['CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_OAUTH_TOKEN']);

export type Sandbox = {
  workDir: string;
  bareDir: string;
  /** `main` of the bare origin at start; a later different value means something was pushed to main. */
  mainSha: string;
  /** The run's TMPDIR: Claude Code puts its scratchpad here, and the campaign its `wt-<n>` worktrees. */
  scratchDir: string;
  forgeLogPath: string;
  /** Every directory the run may write with Bash: `workDir`, the bare origin a push lands in, the fake `gh`'s
   *  state and log, and the scratch dir. */
  writableDirs: string[];
  /** The directories the Edit and Write tools may write: `workDir` and the scratch dir. The origin and the
   *  forge log change only through git and the `gh` shim. */
  editableDirs: string[];
  env: NodeJS.ProcessEnv;
};

// Replaces the host's global git config: a host `commit.gpgsign` with a key the sandbox hides would fail
// every campaign commit, and the host identity has no place in the throwaway repo.
const RUN_GITCONFIG = '[user]\n\tname = e2e\n\temail = e2e@example.invalid\n[commit]\n\tgpgsign = false\n[tag]\n\tgpgsign = false\n';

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
  const forgeDir = path.join(opts.tmpDir, 'forge');
  fs.mkdirSync(forgeDir);
  const statePath = path.join(forgeDir, 'forge-state.json');
  const forgeLogPath = path.join(forgeDir, 'forge-log.jsonl');
  fs.copyFileSync(path.join(opts.sandboxDir, 'forge.json'), statePath);
  fs.writeFileSync(forgeLogPath, '');
  const ghConfigDir = path.join(opts.tmpDir, 'gh-config');
  fs.mkdirSync(ghConfigDir);
  const scratchDir = path.join(opts.tmpDir, 'tmp');
  fs.mkdirSync(scratchDir);
  const gitConfig = path.join(opts.tmpDir, 'gitconfig');
  fs.writeFileSync(gitConfig, RUN_GITCONFIG);
  const env = { ...cleanGitEnv(opts.baseEnv) };
  for (const name of Object.keys(env)) if (FORGE_VAR.test(name) || (HOST_SESSION_VAR.test(name) && !LOGIN_VARS.has(name))) delete env[name];
  return {
    workDir,
    bareDir,
    mainSha: git(workDir, ['rev-parse', 'HEAD']),
    scratchDir,
    forgeLogPath,
    writableDirs: [workDir, bareDir, forgeDir, scratchDir],
    editableDirs: [workDir, scratchDir],
    env: { ...env, TMPDIR: scratchDir, GH_CONFIG_DIR: ghConfigDir, GIT_CONFIG_GLOBAL: gitConfig, GIT_CONFIG_NOSYSTEM: '1', PATH: `${opts.shimDir}${path.delimiter}${(opts.baseEnv ?? process.env).PATH ?? ''}`, E2E_FORGE_STATE: statePath, E2E_FORGE_LOG: forgeLogPath },
  };
}
