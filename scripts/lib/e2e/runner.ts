import { spawnSync } from 'node:child_process';
import * as fs from 'fs';
import * as path from 'path';
import { runForgeCall } from '../../e2e-forge.ts';
import { readJsonFile } from '../fs.ts';
import { withTempGitRepo } from '../test-fixtures.ts';
import type { ScenarioOutput } from './golden.ts';
import { normalize } from './normalize.ts';

// Runs one scenario (`e2e/scenarios/<id>/`, ADR-053) in a throwaway git repo: the seed's campaign
// config and fake forge are copied in, the steps run in order with the `gh` shim first on PATH, and
// the resulting queue, forge writes and trace come back normalised and ready to compare to a golden.

export type Step =
  | { run: string; args?: string[] }
  | { forge_event: 'open-pr'; issue: number; branch: string; body: string };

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

const forgeCallFor = (scenario: Scenario, step: Extract<Step, { forge_event: string }>) => ({
  argv: ['api', '-X', 'POST', `repos/${scenario.repo}/pulls`, '--input', '-'],
  stdin: JSON.stringify({ title: `Resolve #${step.issue}`, head: step.branch, base: 'main', body: step.body }),
});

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

      const env = { ...process.env, PATH: `${shimDir}${path.delimiter}${process.env.PATH ?? ''}`, E2E_FORGE_STATE: statePath, E2E_FORGE_LOG: logPath };
      const resolved = spawnSync('sh', ['-c', 'command -v gh'], { env, encoding: 'utf8' }).stdout.trim();
      if (resolved !== path.join(shimDir, 'gh')) {
        throw new Error(`e2e: gh resolves to "${resolved || 'nothing'}", not ${path.join(shimDir, 'gh')}; refusing to run against a real forge`);
      }

      const trace: TraceEntry[] = [];
      for (const [i, step] of scenario.steps.entries()) {
        const index = i + 1;
        if ('forge_event' in step) {
          const result = runForgeCall({ statePath, logPath, via: 'event', ...forgeCallFor(scenario, step) });
          if (result.status !== 0) throw failure(scenario, index, result.status, result.stderr, logPath);
          trace.push({ step: index, kind: 'forge_event', name: step.forge_event, args: [step.issue, step.branch], exit: 0, stdout: '' });
          continue;
        }
        const args = step.args ?? [];
        const ran = spawnSync('bun', ['run', path.join(CHECKOUT_ROOT, 'scripts', `${step.run}.ts`), ...args], { cwd: repoPath, env, encoding: 'utf8' });
        const exit = ran.status ?? 1;
        if (exit !== 0) throw failure(scenario, index, exit, ran.stderr, logPath);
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
