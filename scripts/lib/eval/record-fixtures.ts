import * as fs from 'fs';
import * as path from 'path';
import { readJsonFile } from '../fs.ts';
import { classifyRunFailure } from './classify-run-failure.ts';
import {
  defaultClaudeRunner,
  effortEnv,
  sandboxRunEnv,
  type ClaudeRunResponse,
  type ClaudeRunner,
  type EffortLevel,
} from './claude-runner.ts';
import {
  buildEntry,
  buildLock,
  checkLock,
  lockPath,
  promptInputs,
  readLock,
  serializeLock,
  type DiscoveredFixture,
} from './fixture-lock.ts';
import { buildManifest, loadReviewerMeta, loadWorkerSpec, workerSpecHash } from './fixture-spec.ts';
import { type RunPermission } from './gate-permission.ts';
import {
  DEFAULT_PLUGIN_REL,
  assertPluginBuilt,
  buildReviewerPrompt,
  listAllRecordableFixtures,
  verifyOAuthAvailable,
} from './record-preflight.ts';
import { withEvalSandbox, type EvalSandboxHandle } from './sandbox.ts';
import { lastResult } from './transcript-parser.ts';
import { assertCanaries, sanitizeTranscript } from './transcript-sanitizer.ts';
import { EvalInfraError, SYNTHETIC_SEED_PROVENANCE, type WorkerFixtureSpec } from './types.ts';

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

export interface FixtureRecordContext {
  repoRoot: string;
  pluginDir: string;
  runner: ClaudeRunner;
  env: NodeJS.ProcessEnv;
  effort?: EffortLevel;
}

function formatFailureReason(last: ReturnType<typeof lastResult>, stderr: string): string {
  const parts = [last?.result, stderr].filter((text): text is string => typeof text === 'string' && text.trim() !== '');
  return parts.join('; ').slice(0, 500) || 'no reason given';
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
  const subtype = last?.subtype ?? 'no result';
  const reason = formatFailureReason(last, run.stderr);
  throw new EvalInfraError('cli', `claude CLI exited ${run.status} (${subtype}) while recording ${fixtureId}: ${reason}`);
}

/** A recording has replaced the hand-written transcript, so the label that says so goes; any other provenance stays. */
function withoutSeedLabel<T extends { provenance?: string }>(fixture: T): T | Omit<T, 'provenance'> {
  const { provenance, ...kept } = fixture;
  return provenance === SYNTHETIC_SEED_PROVENANCE ? kept : fixture;
}

function isFixtureFresh(
  fx: DiscoveredFixture,
  lockStatus: ReturnType<typeof checkLock> | null,
  force: boolean,
): boolean {
  if (force) return false;
  const entry = lockStatus?.fixtures[fx.id];
  if (entry?.ok !== true || entry.notReRecorded) return false;
  return fs.existsSync(path.join(fx.dir, 'transcript.jsonl'));
}

function selectPendingFixtures(options: RecordOptions): { pending: DiscoveredFixture[]; skipped: string[] } {
  const all = listAllRecordableFixtures(options.evalsRoot);
  const targets = options.only ? all.filter((f) => f.id === options.only) : all;
  if (options.only && targets.length === 0) {
    throw new Error(`No fixture "${options.only}" found under ${options.evalsRoot}`);
  }
  const existingLock = fs.existsSync(lockPath(options.evalsRoot)) ? readLock(options.evalsRoot) : null;
  const lockStatus = existingLock ? checkLock(options.repoRoot, options.evalsRoot, existingLock) : null;
  const skipped: string[] = [];
  const pending = targets.filter((fx) => {
    if (isFixtureFresh(fx, lockStatus, options.force === true)) {
      skipped.push(fx.id);
      return false;
    }
    return true;
  });
  return { pending, skipped };
}

function writeWorkerArtifacts(
  ctx: FixtureRecordContext,
  fx: DiscoveredFixture,
  spec: WorkerFixtureSpec,
  runRes: ClaudeRunResponse,
  effects: unknown,
  recordedInputs: Record<string, string> | undefined,
): void {
  const keep = new Set(spec.keep ?? ['report', 'usage']);
  const sanitized = sanitizeTranscript(runRes.stdout, {
    repo: ctx.repoRoot,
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
}

export async function recordWorkerFixture(
  ctx: FixtureRecordContext,
  fx: DiscoveredFixture,
  recordedInputs: Record<string, string> | undefined,
): Promise<void> {
  const spec = loadWorkerSpec(fx.dir, { repoRoot: ctx.repoRoot });
  const bunRun: RunPermission[] = [
    ...(spec.campaignSeed ? (['campaign-gates'] as const) : []),
    ...(spec.pluginScripts ?? []),
  ];
  const forgeSeedPath = spec.forgeSeed ? path.join(ctx.repoRoot, spec.forgeSeed) : undefined;
  const campaignPath = spec.campaignSeed ? path.join(fx.dir, spec.campaignSeed) : undefined;
  // Set here, or a value the caller pinned would send the gates to another copy of the plugin.
  const pluginRootEnv = bunRun.length ? { BLACKHOLE_PLUGIN_ROOT: path.resolve(ctx.pluginDir) } : {};

  const { result: runRes, effects } = await withEvalSandbox(
    {
      fixtureId: fx.id,
      repoRoot: ctx.repoRoot,
      seeds: spec.seeds,
      forgeSeedPath,
      forgeIssues: spec.forgeIssues,
      campaignPath,
    },
    (sb: EvalSandboxHandle) =>
      ctx.runner({
        cwd: sb.repoPath,
        stateDir: sb.stateDir,
        toolsDir: sb.toolsDir,
        prompt: spec.prompt,
        model: spec.model,
        maxTurns: spec.turns,
        pluginDir: ctx.pluginDir,
        env: { ...sandboxRunEnv(sb, ctx.env), ...effortEnv(ctx.effort), ...pluginRootEnv },
        agent: spec.agent,
        bunRun,
      }),
  );

  assertRecordable(runRes, fx.id);
  writeWorkerArtifacts(ctx, fx, spec, runRes, effects, recordedInputs);
}

export async function recordReviewerFixture(
  ctx: FixtureRecordContext,
  fx: DiscoveredFixture,
  recordedInputs: Record<string, string> | undefined,
): Promise<void> {
  const meta = loadReviewerMeta(fx.dir);
  const { result: runRes } = await withEvalSandbox(
    { fixtureId: fx.id, repoRoot: ctx.repoRoot },
    (sb: EvalSandboxHandle) =>
      ctx.runner({
        cwd: sb.repoPath,
        stateDir: sb.stateDir,
        toolsDir: sb.toolsDir,
        prompt: buildReviewerPrompt(fx.dir),
        model: meta.model ?? 'sonnet',
        maxTurns: 8,
        pluginDir: ctx.pluginDir,
        env: { ...sandboxRunEnv(sb, ctx.env), ...effortEnv(ctx.effort) },
        agent: 'reviewer',
      }),
  );

  assertRecordable(runRes, fx.id);

  const sanitized = sanitizeTranscript(runRes.stdout, {
    repo: ctx.repoRoot,
    keepReport: true,
    keepUsage: true,
  });
  fs.writeFileSync(path.join(fx.dir, 'transcript.jsonl'), sanitized, 'utf-8');
  fs.writeFileSync(
    path.join(fx.dir, 'meta.json'),
    `${JSON.stringify({ ...withoutSeedLabel(meta), recordedInputs }, null, 2)}\n`,
    'utf-8',
  );
}

/** Incrementally update fixtures.lock.json after each fixture so reruns are resumable. */
export function updateFixtureLock(repoRoot: string, evalsRoot: string, fixtureId: string): void {
  const file = lockPath(evalsRoot);
  const prev = fs.existsSync(file) ? readLock(evalsRoot) : undefined;
  const updated = buildLock(repoRoot, evalsRoot, { only: fixtureId, previous: prev });
  fs.writeFileSync(file, serializeLock(updated), 'utf-8');
}

export async function recordFixtures(options: RecordOptions): Promise<RecordSummary> {
  const env = options.env ?? process.env;
  if (!options.skipAuthCheck) verifyOAuthAvailable(env);

  const { pending, skipped } = selectPendingFixtures(options);
  const pluginDir = path.join(options.repoRoot, DEFAULT_PLUGIN_REL);
  if (pending.length > 0 && !options.skipBuildCheck) assertPluginBuilt(options.repoRoot, pluginDir);

  // Hashed right after that check: a source edited during a session is not the prompt it ran on.
  const inputsAtBuild = new Map(pending.map((fx) => [fx.id, promptInputs(buildEntry(options.repoRoot, fx).inputs)]));
  const ctx: FixtureRecordContext = {
    repoRoot: options.repoRoot,
    pluginDir,
    runner: options.runner ?? defaultClaudeRunner,
    env,
    effort: options.effort,
  };

  const recorded: string[] = [];
  for (const fx of pending) {
    const recordedInputs = inputsAtBuild.get(fx.id);
    if (fx.kind === 'worker') {
      await recordWorkerFixture(ctx, fx, recordedInputs);
    } else {
      await recordReviewerFixture(ctx, fx, recordedInputs);
    }
    updateFixtureLock(options.repoRoot, options.evalsRoot, fx.id);
    recorded.push(fx.id);
  }

  return { recorded, skipped };
}
