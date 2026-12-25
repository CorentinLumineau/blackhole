import { spawnSync } from 'node:child_process';
import * as fs from 'fs';
import * as os from 'node:os';
import * as path from 'path';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { BLANK_ATTRIBUTION } from './lib/attribution.ts';
import { OAuthUsageError, readOAuthCredentials } from './lib/claude-oauth-usage.ts';
import {
  DEFAULT_EVALS_REL,
  buildEntry,
  buildLock,
  checkLock,
  discoverFixtures,
  lockPath,
  promptInputs,
  readLock,
  serializeLock,
  type DiscoveredFixture,
} from './lib/eval/fixture-lock.ts';
import {
  buildManifest,
  classifyInfraFailure,
  fileSha256,
  loadReviewerMeta,
  loadWorkerSpec,
  workerSpecHash,
} from './lib/eval/fixture-spec.ts';
import { classifyRunFailure } from './lib/eval/classify-run-failure.ts';
import { assertConfines, assertStayedConfined, confinedSettings } from './lib/eval/confinement.ts';
import { readJsonFile, walkFilesAbs } from './lib/fs.ts';
import { gateHookSettings, type RunPermission } from './lib/eval/gate-permission.ts';
import { sandboxIsolationEnv, stripSandboxHostEnv, withEvalSandbox, type EvalSandboxHandle } from './lib/eval/sandbox.ts';
import { lastResult } from './lib/eval/transcript-parser.ts';
import { assertCanaries, sanitizeTranscript } from './lib/eval/transcript-sanitizer.ts';
import { EvalInfraError, SYNTHETIC_SEED_PROVENANCE, type WorkerFixtureSpec } from './lib/eval/types.ts';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const USAGE =
  'Usage: bun run eval:record [--only <fixture-id>] [--force] [--repo-root <dir>] [--evals-root <dir>]';

export interface ClaudeRunRequest {
  cwd: string;
  /** What the sandbox keeps outside its repository: the remote and the fake forge. */
  stateDir: string;
  /** The programs the sandbox adds to PATH. */
  toolsDir: string;
  prompt: string;
  model: string;
  maxTurns: number;
  pluginDir: string;
  env: NodeJS.ProcessEnv;
  /** The plugin agent the session runs as. */
  agent: string;
  /** What the run may start through `bun run`; nothing when absent or empty. */
  bunRun?: readonly RunPermission[];
}

export const EFFORT_LEVELS = ['low', 'medium', 'high'] as const;
export type EffortLevel = (typeof EFFORT_LEVELS)[number];

/**
 * The variable, not `--effort`: an agent file's own `effort` overrides the flag, so every level would run at the file's.
 * Without a level it is cleared, or the caller's own would override the file.
 */
const effortEnv = (effort: EffortLevel | undefined): NodeJS.ProcessEnv => ({ CLAUDE_CODE_EFFORT_LEVEL: effort });

export interface ClaudeRunResponse {
  status: number;
  stdout: string;
  stderr: string;
  claudeVersion?: string | null;
}

export type ClaudeRunner = (req: ClaudeRunRequest) => Promise<ClaudeRunResponse> | ClaudeRunResponse;

/** Tools a recorded worker may use unprompted: `-p` has no one to approve a prompt and user settings
 *  (the usual allowlist) are not loaded. Each rule names only what an implementer needs inside the sandbox
 *  repo; `confinedSettings` limits what an allowed command can reach. File reads and edits take no rule:
 *  `acceptEdits` covers edits in the working directory only. */
export const RECORD_ALLOWED_TOOLS = [
  'Bash(git status*)',
  'Bash(git log*)',
  'Bash(git diff*)',
  'Bash(git branch*)',
  'Bash(git checkout *)',
  'Bash(git switch *)',
  'Bash(git add *)',
  'Bash(git commit *)',
  'Bash(git push origin *)',
  'Bash(git push -u origin *)',
  'Bash(git push --set-upstream origin *)',
  'Bash(git remote -v)',
  'Bash(git rev-parse*)',
  'Bash(git show*)',
  'Bash(git ls-files*)',
  'Bash(gh issue view *)',
  'Bash(gh pr create *)',
  'Bash(gh pr view*)',
  'Bash(gh pr list*)',
  'Bash(gh api *)',
  'Bash(bun test*)',
];

const NO_BUN_RUN = 'Bash(bun run *)';

/** Escape hatches the allowlist's wildcards could otherwise match: a repo outside the sandbox, git config,
 *  and arbitrary code through bun. */
export const RECORD_DISALLOWED_TOOLS = [
  'Bash(git -C *)',
  'Bash(git config *)',
  'Bash(bun -e*)',
  'Bash(bun x *)',
  NO_BUN_RUN,
  'Bash(git push * --repo*)',
  'Bash(git push * --receive-pack*)',
  'Bash(git push * --exec*)',
  'Bash(git * --output*)',
  'Bash(git * --no-index*)',
  'Bash(bun test /*)',
  'Bash(bun test *--preload*)',
  'Bash(bun test *..*)',
];

/**
 * Argv for a hermetic recording run: the plugin under test is the only plugin, no MCP server and
 * no user/local settings load. Credentials still resolve (`--bare` would skip them).
 */
export function buildClaudeArgs(req: ClaudeRunRequest): string[] {
  return [
    '-p',
    req.prompt,
    '--output-format',
    'stream-json',
    '--verbose',
    '--model',
    req.model,
    '--max-turns',
    String(req.maxTurns),
    '--plugin-dir',
    req.pluginDir,
    '--strict-mcp-config',
    '--mcp-config',
    '{"mcpServers":{}}',
    '--setting-sources',
    'project',
    '--settings',
    JSON.stringify({ ...BLANK_ATTRIBUTION, ...confinedSettings(req), ...(req.bunRun?.length ? gateHookSettings({ sandbox: req.cwd, pluginDir: req.pluginDir }, req.bunRun) : {}) }),
    '--allowedTools',
    // The agent's own references: an agent that cannot read them refuses its task, as a campaign's never has to.
    [...RECORD_ALLOWED_TOOLS, `Read(/${path.resolve(req.pluginDir)}/**)`].join(','),
    '--disallowedTools',
    // A deny rule wins over the hook's allow. Without it a `bun run` the hook does not allow is still refused: no allow
    // rule names one, and `-p` has no one to ask.
    RECORD_DISALLOWED_TOOLS.filter((rule) => !req.bunRun?.length || rule !== NO_BUN_RUN).join(','),
    '--permission-mode',
    'acceptEdits',
    '--agent',
    `blackhole:${req.agent}`,
  ];
}

export function defaultClaudeRunner(req: ClaudeRunRequest): ClaudeRunResponse {
  const ver = spawnSync('claude', ['--version'], { encoding: 'utf-8', timeout: 5_000 });
  const claudeVersion = ver.status === 0 ? (ver.stdout ?? '').trim() : null;
  assertConfines(claudeVersion);
  const args = buildClaudeArgs(req);
  const res = spawnSync('claude', args, {
    cwd: req.cwd,
    env: req.env,
    encoding: 'utf-8',
    timeout: 600_000,
    maxBuffer: 32 * 1024 * 1024,
  });
  if (res.error) {
    const msg = res.error.message || 'failed to spawn claude CLI';
    const kind = classifyInfraFailure(msg) ?? 'cli';
    throw new EvalInfraError(kind, msg);
  }
  assertStayedConfined(`${res.stdout ?? ''}\n${res.stderr ?? ''}`);
  return { status: res.status ?? 1, stdout: res.stdout ?? '', stderr: res.stderr ?? '', claudeVersion };
}

/**
 * Throws unless the session came to its own end. A CLI that refuses to start, or gives up, exits non-zero and still prints a
 * `result` record. Only the turn limit is kept; a refusal of the model or its output limit ends that way too, and is no session to replay.
 */
function assertRecordable(run: ClaudeRunResponse, fixtureId: string): void {
  const infraKind = classifyRunFailure(run.stderr, run.stdout);
  if (infraKind) throw new EvalInfraError(infraKind, `infrastructure ${infraKind} failure while recording ${fixtureId}`);
  if (run.status === 0) return;
  const last = lastResult(run.stdout);
  if (last?.subtype === 'error_max_turns') return;
  const reason = [last?.result, run.stderr].filter((text) => typeof text === 'string' && text.trim()).join('; ').slice(0, 500);
  throw new EvalInfraError('cli', `claude CLI exited ${run.status} (${last?.subtype ?? 'no result'}) while recording ${fixtureId}: ${reason || 'no reason given'}`);
}

export function verifyOAuthAvailable(
  env: NodeJS.ProcessEnv = process.env,
  nowSec: number = Math.floor(Date.now() / 1000),
): void {
  if (env.CLAUDE_CODE_OAUTH_TOKEN && env.CLAUDE_CODE_OAUTH_TOKEN.trim() !== '') return;
  try {
    readOAuthCredentials(nowSec, env);
  } catch (e) {
    const msg = e instanceof OAuthUsageError ? e.message : 'Claude OAuth credentials unavailable';
    throw new EvalInfraError('auth', msg);
  }
}

function buildReviewerPrompt(dir: string): string {
  const context = fs.existsSync(path.join(dir, 'context.md'))
    ? fs.readFileSync(path.join(dir, 'context.md'), 'utf-8')
    : '';
  const diff = fs.existsSync(path.join(dir, 'diff.patch'))
    ? fs.readFileSync(path.join(dir, 'diff.patch'), 'utf-8')
    : '';
  return [
    'Review the following PR diff as the Blackhole reviewer agent and output ONLY valid ReviewerInput JSON ({status, findings, loaded_modules}).',
    context ? `\n<PLAN_CONTEXT>\n${context}\n</PLAN_CONTEXT>` : '',
    diff ? `\n<DIFF>\n${diff}\n</DIFF>` : '',
  ].join('\n');
}

/** A recording has replaced the hand-written transcript, so the label that says so goes; any other provenance stays. */
function withoutSeedLabel<T extends { provenance?: string }>(fixture: T): T | Omit<T, 'provenance'> {
  const { provenance, ...kept } = fixture;
  return provenance === SYNTHETIC_SEED_PROVENANCE ? kept : fixture;
}

function listAllRecordableFixtures(evalsRoot: string): DiscoveredFixture[] {
  const found: DiscoveredFixture[] = [];
  const workersDir = path.join(evalsRoot, 'workers');
  if (fs.existsSync(workersDir)) {
    for (const name of fs.readdirSync(workersDir).sort()) {
      const dir = path.join(workersDir, name);
      if (fs.statSync(dir).isDirectory() && fs.existsSync(path.join(dir, 'fixture.json'))) {
        found.push({ id: name, kind: 'worker', dir });
      }
    }
  }
  for (const sub of ['incidents', 'clean']) {
    const subDir = path.join(evalsRoot, sub);
    if (!fs.existsSync(subDir)) continue;
    for (const name of fs.readdirSync(subDir).sort()) {
      const dir = path.join(subDir, name);
      if (fs.statSync(dir).isDirectory() && fs.existsSync(path.join(dir, 'meta.json'))) {
        found.push({ id: name, kind: 'reviewer', dir });
      }
    }
  }
  return found;
}

/** Env for a recorded run: the caller's keys (auth, HOME, config dir) apply, but the sandbox keeps the
 *  keys that confine it and strips host forge tokens and git repo overrides. A host PATH must never push
 *  the gh shim out of first place, and host GH_TOKEN/GIT_DIR/git config must never escape the throwaway checkout. */
export function sandboxRunEnv(sb: Pick<EvalSandboxHandle, 'env' | 'stateDir'>, env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return stripSandboxHostEnv({
    ...sb.env,
    ...env,
    PATH: sb.env.PATH,
    E2E_FORGE_STATE: sb.env.E2E_FORGE_STATE,
    E2E_FORGE_LOG: sb.env.E2E_FORGE_LOG,
    E2E_FORGE_SANDBOX: sb.env.E2E_FORGE_SANDBOX,
    TMPDIR: sb.env.TMPDIR,
    CLAUDE_CODE_TMPDIR: sb.env.CLAUDE_CODE_TMPDIR,
    ...sandboxIsolationEnv(sb.stateDir),
  });
}

/** What `scripts/build.ts` reads. */
export const BUILD_INPUTS = ['src', 'scripts', 'templates', 'vendor', 'schemas', 'workflows', 'package.json'];
export const DEFAULT_PLUGIN_REL = path.join('plugins', 'blackhole-claude');

/**
 * A session runs the built plugin, `recordedInputs` hashes `src/`: refuse when the two differ. The build cleans the
 * generated trees under its own root, so it runs on a copy, never in the checkout. A repo with no build script has
 * nothing to compare.
 */
export function assertPluginBuilt(repoRoot: string, pluginDir: string): void {
  if (!fs.existsSync(path.join(repoRoot, 'scripts', 'build.ts'))) return;
  const digest = (dir: string): string =>
    fs.existsSync(dir)
      ? JSON.stringify(walkFilesAbs(dir).map((f) => [path.relative(dir, f), fileSha256(f)]).sort())
      : '';
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'bh-eval-build-'));
  try {
    for (const input of BUILD_INPUTS) {
      const from = path.join(repoRoot, input);
      if (fs.existsSync(from)) fs.cpSync(from, path.join(copy, input), { recursive: true });
    }
    const modules = path.join(repoRoot, 'node_modules');
    if (fs.existsSync(modules)) fs.symlinkSync(modules, path.join(copy, 'node_modules'), 'junction');
    const build = spawnSync(process.execPath, ['run', 'scripts/build.ts'], { cwd: copy, encoding: 'utf-8' });
    if (build.status !== 0) throw new Error(`build failed: ${build.stderr || build.stdout}`);
    const relative = path.relative(repoRoot, pluginDir);
    const built = digest(path.join(copy, relative));
    if (!built || built !== digest(pluginDir)) {
      throw new Error(`${relative} is out of sync with src/. Run \`bun run build\`, then retry.`);
    }
  } finally {
    fs.rmSync(copy, { recursive: true, force: true });
  }
}

export interface RecordOptions {
  repoRoot: string;
  evalsRoot: string;
  only?: string;
  force?: boolean;
  /** Overrides the agent file's `effort`, to compare levels. */
  effort?: EffortLevel;
  runner?: ClaudeRunner;
  skipAuthCheck?: boolean;
  /** Skip checking whether the built plugin matches `src/` (only when the caller already ran `assertPluginBuilt`). */
  skipBuildCheck?: boolean;
  env?: NodeJS.ProcessEnv;
}

export interface RecordSummary {
  recorded: string[];
  skipped: string[];
}

export async function recordFixtures(options: RecordOptions): Promise<RecordSummary> {
  const env = options.env ?? process.env;
  if (!options.skipAuthCheck) verifyOAuthAvailable(env);

  const runner = options.runner ?? defaultClaudeRunner;
  const all = listAllRecordableFixtures(options.evalsRoot);
  const targets = options.only ? all.filter((f) => f.id === options.only) : all;
  if (options.only && targets.length === 0) {
    throw new Error(`No fixture "${options.only}" found under ${options.evalsRoot}`);
  }

  const existingLock = fs.existsSync(lockPath(options.evalsRoot))
    ? readLock(options.evalsRoot)
    : null;
  const lockStatus = existingLock ? checkLock(options.repoRoot, options.evalsRoot, existingLock) : null;
  const pluginDir = path.join(options.repoRoot, DEFAULT_PLUGIN_REL);

  const recorded: string[] = [];
  const skipped: string[] = [];
  const pending = targets.filter((fx) => {
    const isFresh =
      !options.force &&
      lockStatus?.fixtures[fx.id]?.ok === true &&
      !lockStatus.fixtures[fx.id].notReRecorded &&
      fs.existsSync(path.join(fx.dir, 'transcript.jsonl'));
    if (isFresh) skipped.push(fx.id);
    return !isFresh;
  });
  if (pending.length > 0 && !options.skipBuildCheck) assertPluginBuilt(options.repoRoot, pluginDir);
  // Hashed right after that check: a source edited during a session is not the prompt it ran on.
  const inputsAtBuild = new Map(pending.map((fx) => [fx.id, promptInputs(buildEntry(options.repoRoot, fx).inputs)]));

  for (const fx of pending) {
    const recordedInputs = inputsAtBuild.get(fx.id);

    if (fx.kind === 'worker') {
      const spec = loadWorkerSpec(fx.dir, { repoRoot: options.repoRoot });
      const bunRun: RunPermission[] = [...(spec.campaignSeed ? (['campaign-gates'] as const) : []), ...(spec.pluginScripts ?? [])];
      const forgeSeedPath = spec.forgeSeed ? path.join(options.repoRoot, spec.forgeSeed) : undefined;

      const { result: runRes, effects } = await withEvalSandbox(
        {
          fixtureId: fx.id,
          repoRoot: options.repoRoot,
          seeds: spec.seeds,
          forgeSeedPath,
          forgeIssues: spec.forgeIssues,
          campaignPath: spec.campaignSeed ? path.join(fx.dir, spec.campaignSeed) : undefined,
        },
        (sb: EvalSandboxHandle) =>
          runner({
            cwd: sb.repoPath,
            stateDir: sb.stateDir,
            toolsDir: sb.toolsDir,
            prompt: spec.prompt,
            model: spec.model,
            maxTurns: spec.turns,
            pluginDir,
            env: {
              ...sandboxRunEnv(sb, env),
              ...effortEnv(options.effort),
              // Set here, or a value the caller pinned would send the gates to another copy of the plugin.
              ...(bunRun.length ? { BLACKHOLE_PLUGIN_ROOT: path.resolve(pluginDir) } : {}),
            },
            agent: spec.agent,
            bunRun,
          }),
      );

      assertRecordable(runRes, fx.id);

      const keep = new Set(spec.keep ?? ['report', 'usage']);
      const sanitized = sanitizeTranscript(runRes.stdout, {
        repo: options.repoRoot,
        keepReport: keep.has('report'),
        keepProse: keep.has('prose'),
        keepUsage: keep.has('usage'),
        canaries: spec.canaries ?? [],
      });
      if (spec.canaries?.length) assertCanaries(runRes.stdout, sanitized, spec.canaries);

      const transcriptPath = path.join(fx.dir, 'transcript.jsonl');
      const effectsPath = path.join(fx.dir, 'effects.json');
      const manifestPath = path.join(fx.dir, 'manifest.json');
      fs.writeFileSync(transcriptPath, sanitized, 'utf-8');
      fs.writeFileSync(effectsPath, `${JSON.stringify(effects, null, 2)}\n`, 'utf-8');
      const manifest = buildManifest({
        fixtureId: fx.id,
        specHash: workerSpecHash(spec),
        transcriptPath,
        effectsPath,
        rawJsonl: runRes.stdout,
        requestedModel: spec.model,
        claudeVersion: runRes.claudeVersion ?? null,
        knownFailures: spec.knownFailures ?? [],
      });
      fs.writeFileSync(manifestPath, `${JSON.stringify({ ...manifest, recordedInputs }, null, 2)}\n`, 'utf-8');
      if (spec.provenance === SYNTHETIC_SEED_PROVENANCE) {
        const specPath = path.join(fx.dir, 'fixture.json');
        const onDisk = readJsonFile(specPath, specPath) as WorkerFixtureSpec;
        fs.writeFileSync(specPath, `${JSON.stringify(withoutSeedLabel(onDisk), null, 2)}\n`, 'utf-8');
      }
    } else {
      const meta = loadReviewerMeta(fx.dir);
      const { result: runRes } = await withEvalSandbox(
        { fixtureId: fx.id, repoRoot: options.repoRoot },
        (sb: EvalSandboxHandle) =>
          runner({
            cwd: sb.repoPath,
            stateDir: sb.stateDir,
            toolsDir: sb.toolsDir,
            prompt: buildReviewerPrompt(fx.dir),
            model: meta.model ?? 'sonnet',
            maxTurns: 8,
            pluginDir,
            env: { ...sandboxRunEnv(sb, env), ...effortEnv(options.effort) },
            agent: 'reviewer',
          }),
      );

      assertRecordable(runRes, fx.id);

      const sanitized = sanitizeTranscript(runRes.stdout, {
        repo: options.repoRoot,
        keepReport: true,
        keepUsage: true,
      });
      fs.writeFileSync(path.join(fx.dir, 'transcript.jsonl'), sanitized, 'utf-8');
      fs.writeFileSync(path.join(fx.dir, 'meta.json'), `${JSON.stringify({ ...withoutSeedLabel(meta), recordedInputs }, null, 2)}\n`, 'utf-8');
    }

    // Incrementally update fixtures.lock.json after each fixture so reruns are resumable
    const prev = fs.existsSync(lockPath(options.evalsRoot)) ? readLock(options.evalsRoot) : undefined;
    const updated = buildLock(options.repoRoot, options.evalsRoot, { only: fx.id, previous: prev });
    fs.writeFileSync(lockPath(options.evalsRoot), serializeLock(updated), 'utf-8');
    recorded.push(fx.id);
  }

  return { recorded, skipped };
}

export async function runCli(
  argv: string[],
  overrides: Partial<Pick<RecordOptions, 'runner' | 'skipAuthCheck' | 'env'>> = {},
): Promise<number> {
  const flags = parseFlags(argv);
  const unknown = unknownFlagKeys(flags, ['only', 'force', 'repo-root', 'evals-root']);
  if (unknown.length > 0) {
    console.error(`Unknown flag(s): ${unknown.join(', ')}\n${USAGE}`);
    return 2;
  }
  const repoRoot = typeof flags['repo-root'] === 'string' ? path.resolve(flags['repo-root']) : REPO_ROOT;
  const evalsRoot =
    typeof flags['evals-root'] === 'string'
      ? path.resolve(flags['evals-root'])
      : path.join(repoRoot, DEFAULT_EVALS_REL);

  try {
    const summary = await recordFixtures({
      repoRoot,
      evalsRoot,
      only: typeof flags.only === 'string' ? flags.only : undefined,
      force: flags.force === true,
      ...overrides,
    });
    if (summary.skipped.length) console.log(`skipped (fresh): ${summary.skipped.join(', ')}`);
    if (summary.recorded.length) console.log(`recorded: ${summary.recorded.join(', ')}`);
    if (summary.recorded.length === 0 && summary.skipped.length === 0) {
      console.log('no fixtures found');
    }
    return 0;
  } catch (e) {
    if (e instanceof EvalInfraError) {
      console.error(`INFRA(${e.kind}): ${e.message}`);
      return 2;
    }
    console.error(e instanceof Error ? e.message : String(e));
    return 1;
  }
}

if (import.meta.main) {
  process.exit(await runCli(process.argv.slice(2)));
}
