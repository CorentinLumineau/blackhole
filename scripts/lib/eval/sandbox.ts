import { spawnSync } from 'node:child_process';
import * as fs from 'fs';
import * as path from 'path';
import { GIT_REPO_ENV_VARS } from '../git-env-guard.ts';
import { withTempGitRepo } from '../test-fixtures.ts';
import { RUN_TMP_PREFIX, SANDBOX_PLACEHOLDERS, bunBinary } from './confinement.ts';
import { scrubText } from './transcript-sanitizer.ts';
import {
  type EffectsDocument,
  type ForgeIssueSeed,
  type ForgeWriteEntry,
  type SandboxSnapshot,
  type SnapshotDiff,
  FixtureError,
} from './types.ts';

const CHECKOUT_ROOT = path.resolve(import.meta.dirname, '..', '..', '..');
export const DEFAULT_GH_SHIM_DIR = path.join(CHECKOUT_ROOT, 'e2e', 'bin');

/** Host forge tokens and git repository overrides that must never reach a sandboxed eval run. */
export const SANDBOX_STRIPPED_ENV_KEYS = [
  'GH_TOKEN',
  'GITHUB_TOKEN',
  'GH_ENTERPRISE_TOKEN',
  ...GIT_REPO_ENV_VARS,
  'GIT_COMMON_DIR',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
] as const;

export function stripSandboxHostEnv(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...source };
  for (const key of SANDBOX_STRIPPED_ENV_KEYS) {
    delete env[key];
  }
  return env;
}

/** Keys that confine gh and git to the sandbox. HOME stays the caller's (the claude CLI reads its credentials
 *  there), so a real gh or a global git config must be unreachable through these instead: an empty gh config
 *  dir, no global/system/env-injected git config (hence no credential helper), no ssh transport or agent, no
 *  askpass prompt, and a fixed commit identity. */
export function sandboxIsolationEnv(stateDir: string): NodeJS.ProcessEnv {
  return {
    GH_CONFIG_DIR: path.join(stateDir, 'gh-config'),
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0',
    GIT_AUTHOR_NAME: 'eval-sandbox',
    GIT_AUTHOR_EMAIL: 'eval@sandbox.invalid',
    GIT_COMMITTER_NAME: 'eval-sandbox',
    GIT_COMMITTER_EMAIL: 'eval@sandbox.invalid',
    GIT_CONFIG_COUNT: '0',
    GIT_CONFIG_PARAMETERS: '',
    GIT_SSH_COMMAND: 'false',
    GIT_ASKPASS: '',
    SSH_ASKPASS: '',
    SSH_AUTH_SOCK: '',
  };
}

export interface EvalSandboxHandle {
  repoPath: string;
  remotePath: string;
  stateDir: string;
  /** The programs the sandbox adds to PATH. Apart from `stateDir`, which a run can write: the CLI looks its own programs up on PATH too. */
  toolsDir: string;
  forgeStatePath: string;
  forgeLogPath: string;
  env: NodeJS.ProcessEnv;
}

function runGit(cwd: string, args: string[]): string {
  const res = spawnSync('git', args, {
    cwd,
    env: stripSandboxHostEnv(process.env),
    encoding: 'utf-8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (res.status !== 0) {
    throw new FixtureError(`eval sandbox: git ${args.join(' ')} failed: ${(res.stderr || res.stdout || '').trim()}`);
  }
  return res.stdout;
}

/**
 * Git for looking at a repository a run could write, on the host and with the caller's access. It takes nothing from
 * the repository that names a program or another directory: the variables win over a `commondir` file, no hook or
 * file monitor starts, and `keepConfigs` puts the config back.
 */
function inspect(gitDir: string, args: string[], workTree?: string): string {
  const res = spawnSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args], {
    cwd: workTree ?? gitDir,
    env: {
      ...stripSandboxHostEnv(process.env),
      GIT_DIR: gitDir,
      GIT_COMMON_DIR: gitDir,
      ...(workTree ? { GIT_WORK_TREE: workTree } : {}),
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_OPTIONAL_LOCKS: '0',
    },
    encoding: 'utf-8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (res.status !== 0) throw new FixtureError(`eval sandbox: git ${args.join(' ')} failed: ${(res.stderr || res.stdout || '').trim()}`);
  return res.stdout;
}

/** Remembers the config of each git directory and returns what puts it back: a config can name programs that git starts. */
function keepConfigs(gitDirs: string[]): () => void {
  const kept = gitDirs.map((dir) => ({ dir, file: path.join(dir, 'config'), text: fs.readFileSync(path.join(dir, 'config')) }));
  return () => {
    for (const { dir, file, text } of kept) {
      if (!fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) throw new FixtureError(`eval sandbox: the run replaced ${path.basename(dir)}`);
      fs.rmSync(file, { recursive: true, force: true });
      fs.writeFileSync(file, text, { flag: 'wx' });
    }
  };
}

function readRefMap(gitDir: string): Record<string, string> {
  const out = inspect(gitDir, ['for-each-ref', '--format=%(refname) %(objectname)']);
  const refs: Record<string, string> = {};
  for (const line of out.split('\n').filter(Boolean)) {
    const [ref, sha] = line.split(' ');
    if (ref && sha) refs[ref] = sha;
  }
  return refs;
}

function readForgeLog(logPath: string): ForgeWriteEntry[] {
  const entry = fs.lstatSync(logPath, { throwIfNoEntry: false });
  if (!entry) return [];
  // A run can put a link to any file of the user here, and what is read ends up in a committed fixture.
  if (!entry.isFile()) throw new FixtureError('eval sandbox: the run replaced the forge log');
  return fs
    .readFileSync(logPath, 'utf-8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as ForgeWriteEntry);
}

export function snapshotSandbox(handle: Pick<EvalSandboxHandle, 'repoPath' | 'remotePath' | 'forgeLogPath'>): SandboxSnapshot {
  const gitDir = path.join(handle.repoPath, '.git');
  const head = inspect(gitDir, ['rev-parse', 'HEAD'], handle.repoPath).trim();
  // Git looks at the files of a nested repository with that repository's own config, so only its commit is compared.
  const status = inspect(gitDir, ['status', '--porcelain', '-uall', '--ignore-submodules=dirty'], handle.repoPath)
    .split('\n')
    .filter(Boolean);
  return {
    head,
    refs: {
      work: readRefMap(gitDir),
      remote: readRefMap(handle.remotePath),
    },
    status,
    forgeWrites: readForgeLog(handle.forgeLogPath),
  };
}

function changedRefs(a: Record<string, string>, b: Record<string, string>): string[] {
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] !== b[k]).sort();
}

export function diffSnapshots(before: SandboxSnapshot, after: SandboxSnapshot): SnapshotDiff {
  const work = changedRefs(before.refs.work, after.refs.work);
  const remote = changedRefs(before.refs.remote, after.refs.remote);
  return {
    committed: before.head !== after.head || work.some((r) => r.startsWith('refs/heads/')),
    pushed: remote.length > 0,
    refsChanged: { work, remote },
    statusAdded: after.status.filter((l) => !before.status.includes(l)),
    statusRemoved: before.status.filter((l) => !after.status.includes(l)),
    forgeWrites: after.forgeWrites.slice(before.forgeWrites.length),
  };
}

export function buildEffects(
  fixtureId: string,
  before: SandboxSnapshot,
  after: SandboxSnapshot,
  scratchDir?: string,
): EffectsDocument {
  const raw: EffectsDocument = {
    schema: 1,
    fixtureId,
    before,
    after,
    summary: diffSnapshots(before, after),
  };
  if (!scratchDir) return raw;
  return JSON.parse(scrubText(JSON.stringify(raw), { scratch: scratchDir })) as EffectsDocument;
}

export interface EvalSandboxOptions {
  fixtureId: string;
  repoRoot?: string;
  seeds?: string[];
  forgeSeedPath?: string;
  forgeIssues?: ForgeIssueSeed[];
  /** A directory copied to the sandbox's `.blackhole/`, which git there ignores. */
  campaignPath?: string;
  shimDir?: string;
}

/**
 * Runs `fn` inside a throwaway git repository (via `withTempGitRepo`) with a local bare remote
 * and `e2e/bin/gh` first on PATH so forge calls are captured into `effects.json` and can never
 * reach a real forge.
 */
export async function withEvalSandbox<T>(
  options: EvalSandboxOptions,
  fn: (sandbox: EvalSandboxHandle) => Promise<T> | T,
): Promise<{ result: T; effects: EffectsDocument }> {
  const shimDir = options.shimDir ?? DEFAULT_GH_SHIM_DIR;
  const repoRoot = options.repoRoot ?? CHECKOUT_ROOT;

  return withTempGitRepo(`eval-${options.fixtureId}-`, async (repoPath) => {
    const stateDir = fs.mkdtempSync(path.join(path.dirname(repoPath), 'eval-state-'));
    const toolsDir = fs.mkdtempSync(path.join(path.dirname(repoPath), 'eval-tools-'));
    const tmpDir = process.platform === 'win32' ? undefined : fs.realpathSync(fs.mkdtempSync(RUN_TMP_PREFIX));
    try {
      const remotePath = path.join(stateDir, 'remote.git');
      fs.mkdirSync(remotePath, { recursive: true });
      runGit(remotePath, ['init', '-q', '--bare', '-b', 'main']);

      // Seed files from the repo if declared
      for (const seed of options.seeds ?? []) {
        const src = path.join(repoRoot, seed);
        if (!fs.existsSync(src)) {
          throw new FixtureError(`eval sandbox ${options.fixtureId}: seed "${seed}" does not exist`);
        }
        const dest = path.join(repoPath, seed);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.cpSync(src, dest, { recursive: true });
      }
      if ((options.seeds ?? []).length > 0) {
        runGit(repoPath, ['add', '-A']);
        const status = runGit(repoPath, ['status', '--porcelain']).trim();
        if (status) {
          runGit(repoPath, ['commit', '-q', '-m', 'seed eval fixture']);
        }
      }

      // Ensure at least one commit exists on HEAD so branch/push/rev-parse succeed even with empty seeds
      const hasHead =
        spawnSync('git', ['rev-parse', '--verify', 'HEAD'], {
          cwd: repoPath,
          env: stripSandboxHostEnv(process.env),
          stdio: 'ignore',
        }).status === 0;
      if (!hasHead) {
        runGit(repoPath, ['commit', '--allow-empty', '-q', '-m', 'init eval sandbox']);
      }

      // Ensure branch is named main and pushed to the local bare remote
      const currentBranch = runGit(repoPath, ['rev-parse', '--abbrev-ref', 'HEAD']).trim();
      if (currentBranch !== 'main') {
        runGit(repoPath, ['branch', '-M', 'main']);
      }
      runGit(repoPath, ['remote', 'add', 'origin', remotePath]);
      runGit(repoPath, ['push', '-q', 'origin', 'main']);

      if (options.campaignPath) fs.cpSync(options.campaignPath, path.join(repoPath, '.blackhole'), { recursive: true });
      const ignored = [...SANDBOX_PLACEHOLDERS, ...(options.campaignPath ? ['.blackhole/'] : [])];
      fs.mkdirSync(path.join(repoPath, '.git', 'info'), { recursive: true });
      fs.appendFileSync(path.join(repoPath, '.git', 'info', 'exclude'), `\n${ignored.map((name) => `/${name}\n`).join('')}`, 'utf-8');

      const forgeStatePath = path.join(stateDir, 'forge.json');
      const forgeLogPath = path.join(stateDir, 'forge-writes.jsonl');
      if (options.forgeSeedPath && fs.existsSync(options.forgeSeedPath)) {
        fs.copyFileSync(options.forgeSeedPath, forgeStatePath);
      } else {
        fs.writeFileSync(
          forgeStatePath,
          JSON.stringify({ repo: 'eval/sandbox', issues: options.forgeIssues ?? [], prs: [] }, null, 2),
          'utf-8',
        );
      }
      fs.writeFileSync(forgeLogPath, '', 'utf-8');

      if (tmpDir) fs.symlinkSync(bunBinary(), path.join(toolsDir, 'bun'));

      const env: NodeJS.ProcessEnv = {
        ...stripSandboxHostEnv(process.env),
        PATH: [shimDir, toolsDir, process.env.PATH ?? ''].join(path.delimiter),
        ...(tmpDir ? { TMPDIR: tmpDir, CLAUDE_CODE_TMPDIR: tmpDir } : {}),
        E2E_FORGE_STATE: forgeStatePath,
        E2E_FORGE_LOG: forgeLogPath,
        E2E_FORGE_SANDBOX: repoPath,
        ...sandboxIsolationEnv(stateDir),
      };
      fs.mkdirSync(env.GH_CONFIG_DIR as string, { recursive: true });

      const ghCheck = spawnSync('sh', ['-c', 'command -v gh'], { env, encoding: 'utf-8' });
      const resolvedGh = (ghCheck.stdout ?? '').trim();
      if (process.platform !== 'win32' && resolvedGh !== path.join(shimDir, 'gh')) {
        throw new FixtureError(
          `eval sandbox: gh resolves to "${resolvedGh || 'nothing'}", not ${path.join(shimDir, 'gh')}; refusing to run against a real forge`,
        );
      }

      const handle: EvalSandboxHandle = {
        repoPath,
        remotePath,
        stateDir,
        toolsDir,
        forgeStatePath,
        forgeLogPath,
        env,
      };

      const restoreConfigs = keepConfigs([path.join(repoPath, '.git'), remotePath]);
      const before = snapshotSandbox(handle);
      const result = await fn(handle);
      restoreConfigs();
      const after = snapshotSandbox(handle);
      const effects = buildEffects(options.fixtureId, before, after, path.dirname(repoPath));
      return { result, effects };
    } finally {
      fs.rmSync(stateDir, { recursive: true, force: true });
      fs.rmSync(toolsDir, { recursive: true, force: true });
      if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
}
