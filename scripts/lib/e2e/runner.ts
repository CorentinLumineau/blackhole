import { spawnSync } from 'node:child_process';
import * as fs from 'fs';
import * as path from 'path';
import { runForgeCall } from '../../e2e-forge.ts';
import { readJsonFile } from '../fs.ts';
import { GIT_REPO_ENV_VARS } from '../git-env-guard.ts';
import { withTempGitRepo } from '../test-fixtures.ts';
import type { ScenarioOutput } from './golden.ts';
import { normalize } from './normalize.ts';

// Runs one scenario (`e2e/scenarios/<id>/`, ADR-053) in a throwaway git repo: the seed's campaign
// config and fake forge are copied in, the steps run in order with the `gh` shim first on PATH, and
// the resulting queue, forge writes and trace come back normalised and ready to compare to a golden.

export type ForgeEventStep =
  | { forge_event: 'open-pr'; issue: number; branch: string; body: string; base?: string; title?: string }
  | { forge_event: 'review'; pr: number; event: 'APPROVE' | 'REQUEST_CHANGES' | 'COMMENT'; body?: string }
  | { forge_event: 'check-run'; pr: number; name: string; status?: string; conclusion?: string | null }
  | { forge_event: 'merge-pr'; pr: number; merge_method?: 'merge' | 'squash' | 'rebase' }
  | { forge_event: 'rebase'; pr: number; base: string }
  | { forge_event: 'edit-pr'; pr: number; body?: string; title?: string; base?: string };

export type Step =
  | { run: string; args?: string[]; expect_exit?: number }
  | ForgeEventStep;

export type Scenario = { id: string; forge: 'github'; repo: string; steps: Step[] };

export const CHECKOUT_ROOT = path.resolve(import.meta.dirname, '..', '..', '..');
export const SCENARIOS_DIR = path.join(CHECKOUT_ROOT, 'e2e', 'scenarios');
const DEFAULT_SHIM_DIR = path.join(CHECKOUT_ROOT, 'e2e', 'bin');

export function listScenarios(scenariosDir: string = SCENARIOS_DIR): string[] {
  return fs.readdirSync(scenariosDir).filter((id) => fs.existsSync(path.join(scenariosDir, id, 'scenario.json'))).sort();
}

export function loadScenario(scenarioDir: string): Scenario {
  const file = path.join(scenarioDir, 'scenario.json');
  const scenario = readJsonFile(file, file) as Scenario;
  if (scenario.forge !== 'github') throw new Error(`${file}: forge must be "github", the only forge the shim covers`);
  if (!Array.isArray(scenario.steps) || scenario.steps.length === 0) throw new Error(`${file}: steps must be a non-empty array`);
  return scenario;
}

type TraceEntry = { step: number; kind: 'run' | 'forge_event'; name: string; args: unknown[]; exit: number; stdout: string };

const readLog = (logPath: string): Array<Record<string, unknown>> =>
  fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>) : [];

const prHeadSha = (statePath: string, logPath: string, repo: string, pr: number): { sha: string } | { status: number; stderr: string } => {
  const viewed = runForgeCall({ statePath, logPath, argv: ['api', '-X', 'GET', `repos/${repo}/pulls/${pr}`] });
  if (viewed.status !== 0) return { status: viewed.status, stderr: viewed.stderr };
  const parsed = JSON.parse(viewed.stdout) as { head?: { sha?: string } };
  return { sha: parsed.head?.sha ?? '' };
};

const cleanGitEnv = (): NodeJS.ProcessEnv => {
  const env = { ...process.env };
  for (const name of GIT_REPO_ENV_VARS) delete env[name];
  return env;
};

const runForgeEvent = (
  scenario: Scenario,
  step: ForgeEventStep,
  paths: { statePath: string; logPath: string; repoPath: string },
): { status: number; stderr: string; args: unknown[] } => {
  const call = (argv: string[], body?: unknown) =>
    runForgeCall({ statePath: paths.statePath, logPath: paths.logPath, via: 'event', argv, ...(body === undefined ? {} : { stdin: JSON.stringify(body) }) });

  switch (step.forge_event) {
    case 'open-pr': {
      const res = call(['api', '-X', 'POST', `repos/${scenario.repo}/pulls`, '--input', '-'], {
        title: step.title ?? `Resolve #${step.issue}`,
        head: step.branch,
        base: step.base ?? 'main',
        body: step.body,
      });
      if (res.status !== 0) return { status: res.status, stderr: res.stderr, args: [step.issue, step.branch] };
      const br = spawnSync('git', ['-C', paths.repoPath, 'branch', '-f', step.branch, 'HEAD'], { encoding: 'utf8', env: cleanGitEnv() });
      if (br.status !== 0) {
        return {
          status: br.status ?? 1,
          stderr: br.stderr || `git branch -f ${step.branch} HEAD failed`,
          args: [step.issue, step.branch],
        };
      }
      return { status: 0, stderr: res.stderr, args: [step.issue, step.branch] };
    }
    case 'review': {
      const res = call(['api', '-X', 'POST', `repos/${scenario.repo}/pulls/${step.pr}/reviews`, '--input', '-'], {
        event: step.event,
        body: step.body ?? '',
      });
      return { status: res.status, stderr: res.stderr, args: [step.pr, step.event] };
    }
    case 'check-run': {
      const head = prHeadSha(paths.statePath, paths.logPath, scenario.repo, step.pr);
      if ('status' in head) return { status: head.status, stderr: head.stderr, args: [step.pr, step.name] };
      const conclusion = step.conclusion === undefined ? 'success' : step.conclusion;
      const res = call(['api', '-X', 'POST', `repos/${scenario.repo}/check-runs`, '--input', '-'], {
        head_sha: head.sha,
        name: step.name,
        status: step.status ?? 'completed',
        conclusion,
      });
      return { status: res.status, stderr: res.stderr, args: [step.pr, step.name, conclusion] };
    }
    case 'merge-pr': {
      const mergeMethod = step.merge_method ?? 'squash';
      const res = call(['api', '-X', 'PUT', `repos/${scenario.repo}/pulls/${step.pr}/merge`, '--input', '-'], {
        merge_method: mergeMethod,
      });
      return { status: res.status, stderr: res.stderr, args: [step.pr, mergeMethod] };
    }
    case 'rebase': {
      const head = prHeadSha(paths.statePath, paths.logPath, scenario.repo, step.pr);
      if ('status' in head) return { status: head.status, stderr: head.stderr, args: [step.pr, step.base] };
      const retarget = call(['api', '-X', 'PATCH', `repos/${scenario.repo}/pulls/${step.pr}`, '--input', '-'], { base: step.base });
      if (retarget.status !== 0) return { status: retarget.status, stderr: retarget.stderr, args: [step.pr, step.base] };
      const updated = call(['api', '-X', 'PUT', `repos/${scenario.repo}/pulls/${step.pr}/update-branch`, '--input', '-'], {
        expected_head_sha: head.sha,
      });
      return { status: updated.status, stderr: updated.stderr, args: [step.pr, step.base] };
    }
    case 'edit-pr': {
      const patch: Record<string, string> = {};
      if (step.title !== undefined) patch.title = step.title;
      if (step.body !== undefined) patch.body = step.body;
      if (step.base !== undefined) patch.base = step.base;
      const res = call(['api', '-X', 'PATCH', `repos/${scenario.repo}/pulls/${step.pr}`, '--input', '-'], patch);
      return { status: res.status, stderr: res.stderr, args: [step.pr] };
    }
  }
};

/** A step that leaves nothing but a non-zero exit is reported with the argv the fake forge refused, when it refused one. */
const failure = (scenario: Scenario, index: number, exit: number, stderr: string, logPath: string): Error => {
  const unscripted = readLog(logPath).find((row) => row.op === 'unscripted');
  if (unscripted) return new Error(`e2e scenario ${scenario.id}, step ${index}: unscripted argv: ${(unscripted.argv as string[]).join(' ')}`);
  return new Error(`e2e scenario ${scenario.id}, step ${index} exited ${exit}: ${stderr.trim()}`);
};

/** `shimDir` is where the `gh` shim lives; a runner whose PATH would reach any other `gh` refuses to start. */
export async function runScenario(scenarioDir: string, options: { shimDir?: string } = {}): Promise<ScenarioOutput> {
  const scenario = loadScenario(scenarioDir);
  const shimDir = options.shimDir ?? DEFAULT_SHIM_DIR;

  return withTempGitRepo(`e2e-${scenario.id}-`, async (repoPath) => {
    const stateDir = fs.mkdtempSync(path.join(path.dirname(repoPath), 'e2e-forge-'));
    try {
      const statePath = path.join(stateDir, 'forge.json');
      const logPath = path.join(stateDir, 'forge-writes.jsonl');
      fs.copyFileSync(path.join(scenarioDir, 'seed', 'forge.json'), statePath);
      fs.cpSync(path.join(scenarioDir, 'seed', '.blackhole'), path.join(repoPath, '.blackhole'), { recursive: true });
      const seed = spawnSync('git', ['-C', repoPath, 'commit', '--quiet', '--allow-empty', '-m', 'seed'], { encoding: 'utf8', env: cleanGitEnv() });
      if (seed.status !== 0) throw new Error(`e2e: git seed commit failed: ${(seed.stderr ?? '').trim()}`);

      const env = { ...process.env, PATH: `${shimDir}${path.delimiter}${process.env.PATH ?? ''}`, E2E_FORGE_STATE: statePath, E2E_FORGE_LOG: logPath };
      const resolved = spawnSync('sh', ['-c', 'command -v gh'], { env, encoding: 'utf8' }).stdout.trim();
      if (resolved !== path.join(shimDir, 'gh')) {
        throw new Error(`e2e: gh resolves to "${resolved || 'nothing'}", not ${path.join(shimDir, 'gh')}; refusing to run against a real forge`);
      }

      const trace: TraceEntry[] = [];
      for (const [i, step] of scenario.steps.entries()) {
        const index = i + 1;
        if ('forge_event' in step) {
          const result = runForgeEvent(scenario, step, { statePath, logPath, repoPath });
          if (result.status !== 0) throw failure(scenario, index, result.status, result.stderr, logPath);
          trace.push({ step: index, kind: 'forge_event', name: step.forge_event, args: result.args, exit: 0, stdout: '' });
          continue;
        }
        const args = step.args ?? [];
        const ran = spawnSync('bun', ['run', path.join(CHECKOUT_ROOT, 'scripts', `${step.run}.ts`), ...args], { cwd: repoPath, env, encoding: 'utf8' });
        const exit = ran.status ?? 1;
        const expectedExit = step.expect_exit ?? 0;
        if (exit !== expectedExit) throw failure(scenario, index, exit, ran.stderr, logPath);
        trace.push({ step: index, kind: 'run', name: step.run, args, exit, stdout: ran.stdout });
      }

      const shas = new Map<string, number>();
      const clean = (text: string) => normalize(text, { repoPath, shas });
      const queuePath = path.join(repoPath, '.blackhole', 'queue.json');
      const queueText = fs.existsSync(queuePath) ? fs.readFileSync(queuePath, 'utf8') : 'null';
      return {
        'queue.json': JSON.parse(clean(queueText)),
        'forge-writes.jsonl': readLog(logPath).map((row) => JSON.parse(clean(JSON.stringify(row))) as unknown),
        'trace.json': JSON.parse(clean(JSON.stringify(trace))),
      };
    } finally {
      fs.rmSync(stateDir, { recursive: true, force: true });
    }
  });
}
