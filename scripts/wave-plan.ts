import * as fs from 'fs';
import * as path from 'path';
import { flagValues, parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import type { QueueJson } from './lib/campaign-status/types.ts';
import { readJsonFile } from './lib/fs.ts';
import { checkBatch, planWave, type WaveInput } from './lib/pareto-order.ts';
import { evaluateCampaignDispatch } from './lib/route-artifacts.ts';

// Prints the next wave as JSON: merge actions, then drain, continuing and new units in Pareto order
// (`planWave`, `queue-dag.md` § Scheduling algorithm). Read-only on queue state; `--write` also saves
// the plan to `wave-plan.json` beside the first campaign's queue, a per-machine scratch signal.
// `check-batch` is the drain-first gate for a fan-out built any other way: exit 1 when the batch holds
// new issues while a spawnable drain item (own open PR that needs a worker) is left out (`checkBatch`).

const USAGE =
  'Usage: bun run scripts/wave-plan.ts plan [--write] [--campaign-dir <dir>]... [--pace <json|file>] [--usage <json|file>] [--resource <json|file>] [--parallel-max <n>]\n       bun run scripts/wave-plan.ts check-batch <n,n,...> [--light-only] [--campaign-dir <dir>]';
const DEFAULT_PARALLEL_MAX = 4;

const fail = (code: number, message: string): never => {
  console.error(message);
  return process.exit(code);
};

const gateFlag = (value: string | true | undefined, name: string): unknown => {
  if (value === undefined) return null;
  if (typeof value !== 'string') return fail(2, `--${name} needs a JSON value or a file path\n${USAGE}`);
  if (!value.trimStart().startsWith('{')) return readJsonFile(value, value);
  try {
    return JSON.parse(value);
  } catch {
    return fail(2, `--${name} is not valid JSON\n${USAGE}`);
  }
};

type Config = { repo?: string; parallel_max?: number; wave_scheduling?: { hot_files_max_one_per_wave?: string[] } };

function checkBatchMain(argv: string[]): void {
  const lightOnly = argv.includes('--light-only');
  const rest = argv.filter((a) => a !== '--light-only');
  const flags = parseFlags(rest);
  const unknown = unknownFlagKeys(flags, ['campaign-dir']);
  const list = rest[1] ?? '';
  const proposed = list.split(',').filter(Boolean).map(Number);
  if (unknown.length || list.startsWith('--') || !proposed.length || proposed.some((n) => !Number.isInteger(n) || n < 1)) {
    fail(2, `${unknown.length ? `Unknown flag(s): ${unknown.join(', ')}` : `Invalid batch: ${list}`}\n${USAGE}`);
  }
  const dir = path.resolve(process.cwd(), typeof flags['campaign-dir'] === 'string' ? flags['campaign-dir'] : '.blackhole');
  const queuePath = path.join(dir, 'queue.json');
  if (!fs.existsSync(queuePath)) fail(1, `wave-plan: no queue at ${queuePath}`);
  const queue = readJsonFile(queuePath, queuePath) as QueueJson;
  const r = checkBatch(queue.issues ?? {}, proposed, lightOnly);
  if (!r.ok) {
    fail(1, `wave-plan: drain first. The batch holds new issue(s) ${r.offenders.map((n) => `#${n}`).join(', ')} while spawnable drain item(s) ${r.skipped.map((n) => `#${n}`).join(', ')} are left out.`);
  }
  console.log(JSON.stringify(proposed));
}

function main(): void {
  const argv = process.argv.slice(2);
  if (argv[0] === 'check-batch') return checkBatchMain(argv);
  const flags = parseFlags(argv);
  const unknown = unknownFlagKeys(flags, ['campaign-dir', 'write', 'pace', 'usage', 'resource', 'parallel-max']);
  const parallelFlag = flags['parallel-max'] === undefined ? null : Number(flags['parallel-max']);
  if (argv[0] !== 'plan' || unknown.length || (parallelFlag !== null && (!Number.isInteger(parallelFlag) || parallelFlag < 1))) {
    fail(2, `${unknown.length ? `Unknown flag(s): ${unknown.join(', ')}\n` : ''}${USAGE}`);
  }
  const dirs = flagValues(argv, 'campaign-dir').map((d) => path.resolve(process.cwd(), d));
  if (dirs.length === 0) dirs.push(path.resolve(process.cwd(), '.blackhole'));

  const dirOf = new Map<string, string>();
  const configs: Config[] = [];
  const campaigns: WaveInput['campaigns'] = dirs.map((dir) => {
    const queuePath = path.join(dir, 'queue.json');
    if (!fs.existsSync(queuePath)) fail(1, `wave-plan: no queue at ${queuePath}`);
    const configPath = path.join(dir, 'config.json');
    const config = (fs.existsSync(configPath) ? readJsonFile(configPath, configPath) : {}) as Config;
    const queue = readJsonFile(queuePath, queuePath) as QueueJson;
    const base = config.repo ?? path.basename(path.dirname(dir));
    const repo = dirOf.has(base) ? `${base}@${dir}` : base;
    dirOf.set(repo, dir);
    configs.push(config);
    return { repo, issues: queue.issues ?? {}, userQueueOrder: queue.user_queue_order ?? [], hotFiles: config.wave_scheduling?.hot_files_max_one_per_wave ?? [] };
  });

  const plan = planWave({
    campaigns,
    parallelMax: parallelFlag ?? configs[0].parallel_max ?? DEFAULT_PARALLEL_MAX,
    pace: gateFlag(flags.pace, 'pace') as WaveInput['pace'],
    usage: gateFlag(flags.usage, 'usage') as WaveInput['usage'],
    resource: gateFlag(flags.resource, 'resource') as WaveInput['resource'],
    verdictFor: (repo, issue) => evaluateCampaignDispatch(dirOf.get(repo)!, issue),
  });
  if (plan.missingGates.length) {
    fail(2, `wave-plan: a heavy step is a candidate, so the gate verdicts are required; missing ${plan.missingGates.map((g) => `--${g}`).join(', ')}\n${USAGE}`);
  }
  for (const h of plan.held) console.error(`held ${h.id}: ${h.reason}${h.detail ? ` (${h.detail.join('; ')})` : ''}`);
  const json = JSON.stringify(plan);
  if (flags.write) {
    const target = path.join(dirs[0], 'wave-plan.json');
    fs.writeFileSync(`${target}.tmp`, json);
    fs.renameSync(`${target}.tmp`, target);
  }
  console.log(json);
}

if (import.meta.main) main();
