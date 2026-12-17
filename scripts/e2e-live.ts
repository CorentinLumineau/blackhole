import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawnSync } from 'node:child_process';
import { ABLATIONS, type Ablation } from './lib/e2e/live/attestation.ts';
import { CHECKOUT_ROOT } from './lib/e2e/scenarios.ts';
import { DEFAULT_ATTESTATION_PATH, DEFAULT_EVALS_DIR, DEFAULT_PLUGIN_DIR, declaredHookEvents, evaluateSpike, runLive, runMiniCampaign, runSpike, spikePrintCommand, type SpikeVerdict } from './lib/e2e/live/commands.ts';

// The live tier (ADR-053 D3, T5): `spike` proves how `claude -p` is isolated from the host, `run`
// writes e2e/attestation.json, `mini` runs one graded mini-campaign and keeps its directory to read. All spend subscription usage, so neither runs in CI or `bun run e2e`.

const USAGE = `usage:
  bun run scripts/e2e-live.ts spike [--print | --check <baseline.jsonl> <plugin.jsonl>] [--plugin-dir <dir>] [--model <m>] [--max-budget-usd <usd>]
  bun run scripts/e2e-live.ts run --max-cost-usd <usd> --k 3 --model <m> [--ablation none|with-without] [--plugin-dir <dir>] [--evals-dir <dir>] [--out <file>]
  bun run scripts/e2e-live.ts mini --max-budget-usd <usd> --model <m> [--plugin-dir <dir>] [--dir <dir>]`;

const RELATIVE_PLUGIN_DIR = 'plugins/blackhole-claude';

function flag(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

function number(value: string | undefined, name: string): number {
  const n = Number(value);
  if (!value || !Number.isFinite(n) || n <= 0) throw new Error(`${name} must be a positive number`);
  return n;
}

function ablation(value: string | undefined): Ablation {
  const mode = value ?? 'none';
  if (!(ABLATIONS as readonly string[]).includes(mode)) throw new Error(`--ablation must be one of ${ABLATIONS.join(', ')}`);
  return mode as Ablation;
}

/** A capture's exit code is the number in the `.exit` file beside its `.jsonl`; a missing or unreadable file is `undefined`. */
function readExitCode(capture: string): number | undefined {
  const file = capture.replace(/\.jsonl$/, '.exit');
  if (!fs.existsSync(file)) return undefined;
  const code = Number(fs.readFileSync(file, 'utf8').trim());
  return Number.isInteger(code) ? code : undefined;
}

function checkCaptures(baseline: string | undefined, plugin: string | undefined, pluginDir: string): SpikeVerdict {
  if (!baseline || !plugin) throw new Error('--check needs two files: <baseline.jsonl> <plugin.jsonl>');
  const side = (file: string) => ({ stream: fs.readFileSync(file, 'utf8'), exitCode: readExitCode(file) });
  return evaluateSpike({ baseline: side(baseline), plugin: side(plugin), declaredEvents: declaredHookEvents(pluginDir) });
}

function main(argv: string[]): number {
  const [command, ...rest] = argv;
  const pluginDir = flag(rest, '--plugin-dir') ?? DEFAULT_PLUGIN_DIR;
  if (command === 'spike') {
    const model = flag(rest, '--model') ?? 'sonnet';
    const maxBudgetUsd = rest.includes('--max-budget-usd') ? number(flag(rest, '--max-budget-usd'), '--max-budget-usd') : 0.25;
    if (rest.includes('--print')) {
      console.log(spikePrintCommand({ pluginDir: flag(rest, '--plugin-dir') ?? RELATIVE_PLUGIN_DIR, model, maxBudgetUsd }));
      return 0;
    }
    const checkAt = rest.indexOf('--check');
    const verdict = checkAt >= 0 ? checkCaptures(rest[checkAt + 1], rest[checkAt + 2], pluginDir) : runSpike({ pluginDir, model, maxBudgetUsd });
    console.log(verdict.pass ? 'spike: pass' : `spike: fail (${verdict.reasons.join(', ')})`);
    return verdict.pass ? 0 : 1;
  }
  if (command === 'run') {
    const k = Number(flag(rest, '--k') ?? 3);
    const model = flag(rest, '--model');
    if (!model) throw new Error('--model is required: pin the model the attestation names');
    const commit = spawnSync('git', ['-C', CHECKOUT_ROOT, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
    const attestation = runLive({
      pluginDir,
      model,
      maxCostUsd: number(flag(rest, '--max-cost-usd'), '--max-cost-usd'),
      ablation: ablation(flag(rest, '--ablation')),
      k,
      evalsDir: flag(rest, '--evals-dir') ?? DEFAULT_EVALS_DIR,
      outPath: flag(rest, '--out') ?? DEFAULT_ATTESTATION_PATH,
      commit,
    });
    console.log(`live run: ${attestation.verdict}${attestation.fail_reasons.length ? ` (${attestation.fail_reasons.join(', ')})` : ''}`);
    return attestation.verdict === 'pass' ? 0 : 1;
  }
  if (command === 'mini') {
    const model = flag(rest, '--model');
    if (!model) throw new Error('--model is required');
    const maxBudgetUsd = number(flag(rest, '--max-budget-usd'), '--max-budget-usd');
    const dir = flag(rest, '--dir') ?? fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-live-mini-'));
    const run = runMiniCampaign({ pluginDir, model, maxBudgetUsd, dir });
    console.log(JSON.stringify(run, null, 2));
    const held = run.intact && [...Object.values(run.invariants), ...Object.values(run.outcomes)].every(Boolean);
    return held ? 0 : 1;
  }
  console.error(USAGE);
  return 2;
}

if (import.meta.main) {
  try {
    process.exit(main(process.argv.slice(2)));
  } catch (err) {
    console.error(`e2e-live: ${(err as Error).message}`);
    process.exit(2);
  }
}
