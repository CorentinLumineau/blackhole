import { spawnSync } from 'node:child_process';
import * as fs from 'fs';
import * as path from 'path';
import { originHeadSha, originMerge } from '../../e2e-forge.ts';
import { readJsonFile } from '../fs.ts';
import { withTempGitRepo } from '../test-fixtures.ts';
import type { ForgeContext } from './fake-forge.ts';
import { runForgeEvent, type ForgeEventStep } from './forge-events.ts';
import { GOLDEN_FILES, type ScenarioOutput } from './golden.ts';
import { normalize, REPO_PLACEHOLDER } from './normalize.ts';
import {
  applyOrigin,
  BARE_ORIGIN,
  createBareOrigin,
  createSeedCommit,
  runGitCommit,
  SANDBOX_GIT_ENV,
  sandboxGitEnv,
  type GitCommitStep,
} from './sandbox-git.ts';
import { CHECKOUT_ROOT, SCENARIOS_DIR, listScenarios } from './scenarios.ts';

// Runs one scenario (`e2e/scenarios/<id>/`, ADR-053) in a throwaway git repo: the seed's campaign
// config and fake forge are copied in, the steps run in order with the `gh` shim first on PATH, and
// the resulting queue, forge writes and trace come back normalised and ready to compare to a golden.

export type { ForgeEventStep, GitCommitStep };

type RunStep = { run: string; args?: string[]; expect_exit?: number; stdout_pick?: string[] };

/** A run step's args may carry `REPO_PLACEHOLDER`, for scripts that refuse a relative path. */
export type Step = RunStep | ForgeEventStep | GitCommitStep;

/** A golden-only assertion: the golden file it names is compared by `compareGolden`; `covers` tags the units it proves (e2e/behaviours.md). */
export type Assertion = { golden: string; covers?: string[] };

/**
 * `origin` is added as the throwaway repo's `origin` remote (a Gitea scenario needs a known host for its web URLs), or
 * is `BARE_ORIGIN`;
 * `outputs` are repo-relative JSON files read after the last step and compared as `golden/outputs.json`.
 */
export type Scenario = {
  id: string;
  forge: 'github' | 'gitea';
  repo: string;
  steps: Step[];
  origin?: string;
  outputs?: string[];
  assert?: Assertion[];
};

export { applyOrigin, BARE_ORIGIN, CHECKOUT_ROOT, listScenarios, runGitCommit, SANDBOX_GIT_ENV, SCENARIOS_DIR };

const DEFAULT_SHIM_DIR = path.join(CHECKOUT_ROOT, 'e2e', 'bin');

/**
 * Wall-clock bound on one scenario step. It sits under bun test's 60 s per-test timeout so a step that never exits fails
 * the scenario by name; a step blocks its test worker synchronously, and bun's own timeout reports only the test.
 * 45 s leaves headroom for shared CI runners under contention while still failing before the 60 s per-test timeout.
 */
export const STEP_TIMEOUT_MS = 45_000;

export function loadScenario(scenarioDir: string): Scenario {
  const file = path.join(scenarioDir, 'scenario.json');
  const scenario = readJsonFile(file, file) as Scenario;
  if (scenario.forge !== 'github' && scenario.forge !== 'gitea') throw new Error(`${file}: forge must be "github" or "gitea", the forges the shims cover`);
  if (!Array.isArray(scenario.steps) || scenario.steps.length === 0) throw new Error(`${file}: steps must be a non-empty array`);
  const goldenFiles = GOLDEN_FILES.filter((name) => name !== 'outputs.json' || scenario.outputs?.length);
  for (const [i, entry] of (scenario.assert ?? []).entries()) {
    if ('expect' in entry) throw new Error(`${file}: assert[${i}] carries expect, which is not evaluated by this runner`);
    if (!(goldenFiles as readonly string[]).includes(entry.golden)) throw new Error(`${file}: assert[${i}] golden "${entry.golden}" is not a golden file of this scenario (${goldenFiles.join(', ')})`);
  }
  return scenario;
}

/** `stderr` is traced only for a run step that exits non-zero: it carries a refusal's reason, and passing steps keep their shape. */
type TraceEntry = { step: number; kind: 'run' | 'forge_event' | 'git_commit'; name: string; args: unknown[]; exit: number; stdout: string; stderr?: string };

const readLog = (logPath: string): Array<Record<string, unknown>> =>
  fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>) : [];

/** The failure for the first argv the fake forge refused, or null when it refused none. */
const unscriptedError = (scenario: Scenario, index: number, logPath: string): Error | null => {
  const unscripted = readLog(logPath).find((row) => row.op === 'unscripted');
  return unscripted ? new Error(`e2e scenario ${scenario.id}, step ${index}: unscripted argv: ${(unscripted.argv as string[]).join(' ')}`) : null;
};

/** A step that leaves nothing but a non-zero exit is reported with the argv the fake forge refused, when it refused one. */
const failure = (scenario: Scenario, index: number, exit: number, stderr: string, logPath: string): Error =>
  unscriptedError(scenario, index, logPath) ?? new Error(`e2e scenario ${scenario.id}, step ${index} exited ${exit}: ${stderr.trim()}`);

/** A step the producer finished with exit 0 can still have met an argv nobody scripted (it swallows forge errors): that fails the scenario too. */
export const assertNoUnscripted = (scenario: Scenario, index: number, logPath: string): void => {
  const error = unscriptedError(scenario, index, logPath);
  if (error) throw error;
};

/** The declared output files, parsed; a path that was not written fails the scenario naming it. */
const readOutputs = (scenario: Scenario, repoPath: string, lenient: boolean): Record<string, unknown> =>
  Object.fromEntries(
    (scenario.outputs ?? []).map((rel) => {
      const file = path.join(repoPath, rel);
      if (!fs.existsSync(file)) {
        if (lenient) return [rel, null];
        throw new Error(`e2e scenario ${scenario.id}: declared output ${rel} was not written`);
      }
      return [rel, readJsonFile(file, rel)];
    }),
  );

// Drop every gh, GitHub, GitLab and Gitea variable (tokens, enterprise/instance host, actions markers)
// so host forge config cannot leak into scenario steps (mirrors `live/sandbox.ts`).
const FORGE_VAR = /^(GH_|GITHUB_|GLAB_|GITLAB_|GITEA_)/;
const HOST_ONLY_VARS = new Set(['BLACKHOLE_OWNER_GH_TOKEN', 'BLACKHOLE_OWNER_LOGIN', 'UNHARNESSED_BIN']);

export const buildSandboxEnv = (
  shimDir: string,
  statePath: string,
  logPath: string,
  baseEnv: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv => {
  const hostEnv = { ...baseEnv };
  for (const name of Object.keys(hostEnv)) {
    if (FORGE_VAR.test(name) || HOST_ONLY_VARS.has(name)) delete hostEnv[name];
  }
  // Without `sandboxGitEnv` a run inside a git hook hands the scripts the host's `GIT_DIR`, and they push there.
  return {
    ...sandboxGitEnv(hostEnv),
    PATH: `${shimDir}${path.delimiter}${baseEnv.PATH ?? ''}`,
    E2E_FORGE_STATE: statePath,
    E2E_FORGE_LOG: logPath,
  };
};

const assertShimsOnPath = (shimDir: string, env: NodeJS.ProcessEnv): void => {
  for (const tool of ['gh', 'gt']) {
    const resolved = spawnSync('sh', ['-c', `command -v ${tool}`], { env, encoding: 'utf8' }).stdout.trim();
    if (resolved !== path.join(shimDir, tool)) {
      throw new Error(`e2e: ${tool} resolves to "${resolved || 'nothing'}", not ${path.join(shimDir, tool)}; refusing to run against a real forge`);
    }
  }
};

type StepExecutionContext = {
  repoPath: string;
  statePath: string;
  logPath: string;
  ctx: ForgeContext;
  env: NodeJS.ProcessEnv;
  stepTimeoutMs: number;
  stub?: ReadonlySet<string>;
  lenient: boolean;
};

const pickPath = (root: unknown, dotted: string): unknown =>
  dotted.split('.').reduce<unknown>((cur, seg) => (cur !== null && typeof cur === 'object' ? (cur as Record<string, unknown>)[seg] : undefined), root);

const pickJsonStdout = (raw: string, paths: string[]): string => {
  const parsed = JSON.parse(raw) as unknown;
  return `${JSON.stringify(Object.fromEntries(paths.map((p) => [p, pickPath(parsed, p)])), null, 2)}\n`;
};

const executeRunStep = (scenario: Scenario, step: RunStep, index: number, exec: StepExecutionContext): TraceEntry => {
  const args = step.args ?? [];
  const expectedExit = step.expect_exit ?? 0;
  if (exec.stub?.has(step.run)) {
    return { step: index, kind: 'run', name: step.run, args, exit: expectedExit, stdout: '' };
  }
  const argv = args.map((arg) => arg.split(REPO_PLACEHOLDER).join(exec.repoPath));
  const ran = spawnSync('bun', ['run', path.join(CHECKOUT_ROOT, 'scripts', `${step.run}.ts`), ...argv], {
    cwd: exec.repoPath,
    env: exec.env,
    encoding: 'utf8',
    timeout: exec.stepTimeoutMs,
    killSignal: 'SIGKILL',
  });
  if ((ran.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT') {
    throw new Error(`e2e scenario ${scenario.id}, step ${index} (${step.run}) did not exit within ${exec.stepTimeoutMs} ms`);
  }
  const exit = ran.status ?? 1;
  if (!exec.lenient) {
    if (exit !== expectedExit) throw failure(scenario, index, exit, ran.stderr, exec.logPath);
    assertNoUnscripted(scenario, index, exec.logPath);
  }
  const stdout = exit === 0 && step.stdout_pick ? pickJsonStdout(ran.stdout, step.stdout_pick) : ran.stdout;
  return { step: index, kind: 'run', name: step.run, args, exit, stdout, ...(exit === 0 ? {} : { stderr: ran.stderr }) };
};

const executeStep = (scenario: Scenario, step: Step, index: number, exec: StepExecutionContext): TraceEntry => {
  if ('forge_event' in step) {
    const result = runForgeEvent(scenario, step, { statePath: exec.statePath, logPath: exec.logPath, repoPath: exec.repoPath, ctx: exec.ctx });
    if (result.status !== 0 && !exec.lenient) throw failure(scenario, index, result.status, result.stderr, exec.logPath);
    return { step: index, kind: 'forge_event', name: step.forge_event, args: result.args, exit: 0, stdout: '' };
  }
  if ('git_commit' in step) {
    const result = runGitCommit(exec.repoPath, step);
    if (result.status !== 0 && !exec.lenient) throw failure(scenario, index, result.status, result.stderr, exec.logPath);
    return { step: index, kind: 'git_commit', name: step.branch, args: [step.git_commit, step.branch], exit: 0, stdout: result.stdout };
  }
  return executeRunStep(scenario, step, index, exec);
};

const collectScenarioOutput = (
  scenario: Scenario,
  repoPath: string,
  logPath: string,
  trace: TraceEntry[],
  lenient: boolean,
): ScenarioOutput => {
  const shas = new Map<string, number>();
  const clean = (text: string) => normalize(text, { repoPath, shas });
  const queuePath = path.join(repoPath, '.blackhole', 'queue.json');
  const queueText = fs.existsSync(queuePath) ? fs.readFileSync(queuePath, 'utf8') : 'null';
  return {
    'queue.json': JSON.parse(clean(queueText)),
    'forge-writes.jsonl': readLog(logPath).map((row) => JSON.parse(clean(JSON.stringify(row))) as unknown),
    'trace.json': JSON.parse(clean(JSON.stringify(trace))),
    ...(scenario.outputs?.length ? { 'outputs.json': JSON.parse(clean(JSON.stringify(readOutputs(scenario, repoPath, lenient)))) as Record<string, unknown> } : {}),
  };
};

/**
 * `shimDir` is where the `gh` shim lives; a runner whose PATH would reach any other `gh` refuses to start.
 * `stub` names scripts whose steps exit as expected without running: the falsifiability proof's mutation. A stubbed
 * run records a failing later step instead of throwing, since what depended on the missing effect is the evidence.
 */
export async function runScenario(
  scenarioDir: string,
  options: { shimDir?: string; stepTimeoutMs?: number; stub?: ReadonlySet<string> } = {},
): Promise<ScenarioOutput> {
  const scenario = loadScenario(scenarioDir);
  const shimDir = options.shimDir ?? DEFAULT_SHIM_DIR;
  const stepTimeoutMs = options.stepTimeoutMs ?? STEP_TIMEOUT_MS;
  const lenient = options.stub !== undefined;

  return withTempGitRepo(`e2e-${scenario.id}-`, async (repoPath) => {
    const stateDir = fs.mkdtempSync(path.join(path.dirname(repoPath), 'e2e-forge-'));
    try {
      const statePath = path.join(stateDir, 'forge.json');
      const logPath = path.join(stateDir, 'forge-writes.jsonl');
      fs.copyFileSync(path.join(scenarioDir, 'seed', 'forge.json'), statePath);
      fs.cpSync(path.join(scenarioDir, 'seed', '.blackhole'), path.join(repoPath, '.blackhole'), { recursive: true });
      createSeedCommit(repoPath);

      const env = buildSandboxEnv(shimDir, statePath, logPath);
      const bareOrigin = scenario.origin === BARE_ORIGIN;
      if (bareOrigin) createBareOrigin(repoPath);
      else if (scenario.origin) applyOrigin(repoPath, scenario.origin);
      const ctx: ForgeContext = bareOrigin ? { headSha: originHeadSha(repoPath), merge: originMerge(repoPath) } : {};
      assertShimsOnPath(shimDir, env);

      const exec: StepExecutionContext = { repoPath, statePath, logPath, ctx, env, stepTimeoutMs, stub: options.stub, lenient };
      const trace = scenario.steps.map((step, i) => executeStep(scenario, step, i + 1, exec));
      return collectScenarioOutput(scenario, repoPath, logPath, trace, lenient);
    } finally {
      fs.rmSync(stateDir, { recursive: true, force: true });
    }
  });
}
