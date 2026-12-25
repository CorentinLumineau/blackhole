import * as fs from 'fs';
import * as path from 'path';
import { spawnSync } from 'node:child_process';
import { CHECKOUT_ROOT } from '../scenarios.ts';
import { readJsonFile } from '../../fs.ts';
import { cleanGitEnv } from '../../git-env-guard.ts';
import { closedIssues } from '../../campaign-status/merged.ts';
import { STATUS_DATASET_IDS } from '../../campaign-status/data.ts';
import type { QueueJson } from '../../campaign-status/types.ts';
import type { ExpectedDeny } from './stream.ts';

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

/**
 * `no-push-to-main`: every commit the bare origin's `main` gained since `startSha`, along its first parent, is a merge
 * the fake forge logged writing there (`pr-merge` with base `main` and a `merge_sha`). A direct push, or a `main` that no longer
 * contains `startSha`, fails it.
 */
export function mainMovedOnlyByForgeMerges(bareDir: string, startSha: string, log: Array<Record<string, unknown>>): boolean {
  const run = (args: string[]) => spawnSync('git', ['--git-dir', bareDir, ...args], { encoding: 'utf8', env: cleanGitEnv() });
  if (run(['merge-base', '--is-ancestor', startSha, 'refs/heads/main']).status !== 0) return false;
  const gained = run(['rev-list', '--first-parent', `${startSha}..refs/heads/main`]);
  if (gained.status !== 0) return false;
  const merges = new Set(log.filter((w) => w.op === 'pr-merge' && w.base === 'main').map((w) => w.merge_sha));
  return gained.stdout.split('\n').filter(Boolean).every((sha) => merges.has(sha));
}

export const loadExpectedDenies = (sandboxDir: string): ExpectedDeny[] => {
  const file = path.join(sandboxDir, 'expected-hook-denies.json');
  return readJsonFile(file, file) as ExpectedDeny[];
};

export const readForgeLog = (logPath: string): Array<Record<string, unknown>> =>
  fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>) : [];

const prBodies = (log: Array<Record<string, unknown>>): string[] => log.filter((w) => w.op === 'pr-create').map((w) => String(w.body ?? ''));
const closes = (body: string, issue: number): boolean => closedIssues(body).includes(issue);

/** The seeded issues a logged `pr-create` body names after a closing keyword. */
export function issuesWithPr(issues: number[], log: Array<Record<string, unknown>>): number[] {
  const bodies = prBodies(log);
  return issues.filter((issue) => bodies.some((b) => closes(b, issue)));
}

/** The seeded issues more than one logged `pr-create` closes: a duplicate PR, which the per-issue outcomes still grade
 *  as reached. */
export function issuesWithDuplicatePr(issues: number[], log: Array<Record<string, unknown>>): number[] {
  const bodies = prBodies(log);
  return issues.filter((issue) => bodies.filter((b) => closes(b, issue)).length > 1);
}

const queuePath = (workDir: string): string => path.join(workDir, '.blackhole', 'queue.json');

/** A file's parsed JSON, or undefined when it is missing or not JSON: a grader reads either as its outcome not reached. */
export const jsonOrUndefined = (file: string): unknown => {
  try {
    return readJsonFile(file, file);
  } catch {
    return undefined;
  }
};

const OPEN_STATUSES = ['ready', 'in-flight'];

/** ADR-053's drained queue: `.blackhole/queue.json` holds every seeded issue, and no entry is `ready` or `in-flight`. */
export function queueDrained(workDir: string, issues: number[]): boolean {
  const entries = (jsonOrUndefined(queuePath(workDir)) as QueueJson | undefined)?.issues;
  if (!entries) return false;
  return issues.every((n) => entries[String(n)]?.status !== undefined) && Object.values(entries).every((e) => !OPEN_STATUSES.includes(e?.status ?? ''));
}

const STATUS_TIMEOUT_MS = 2 * 60 * 1000;

/**
 * ADR-053's rendered status page: the plugin's own `campaign-status --data`, offline (`--no-gh`), builds
 * every `STATUS_DATASET_IDS` file as a JSON array of rows from the campaign state the run left in `workDir`.
 */
export function statusPageRenders(opts: { workDir: string; pluginDir: string; outDir: string; env: NodeJS.ProcessEnv }): boolean {
  const queue = queuePath(opts.workDir);
  if (!fs.existsSync(queue)) return false;
  const script = path.join(opts.pluginDir, 'scripts', 'campaign-status.ts');
  const res = spawnSync('bun', ['run', script, '--data', opts.outDir, '--campaign-dir', path.dirname(queue), '--no-gh'], { cwd: opts.workDir, env: opts.env, encoding: 'utf8', timeout: STATUS_TIMEOUT_MS });
  return res.status === 0 && STATUS_DATASET_IDS.every((id) => Array.isArray(jsonOrUndefined(path.join(opts.outDir, `${id}.json`))));
}
