import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawnSync } from 'node:child_process';
import { assertPluginBuilt, BUILD_INPUTS } from './lib/e2e/live/plugin-build.ts';
import { parseFlags, unknownFlagKeys, type Flags } from './lib/argv-flags.ts';
import { ABLATIONS, type Ablation } from './lib/e2e/live/attestation.ts';
import { CHECKOUT_ROOT } from './lib/e2e/scenarios.ts';
import { ATTESTATION_REL } from './lib/release-gate.ts';
import { DEFAULT_ATTESTATION_PATH, DEFAULT_EVALS_DIR, DEFAULT_PLUGIN_DIR, declaredHookEvents, evaluateSpike, miniHeld, runLive, runMiniCampaign, runSpike, spikePrintCommand, type SpikeVerdict } from './lib/e2e/live/commands.ts';

// The live tier (ADR-053 D3, T5): `spike` proves how `claude -p` is isolated from the host, `run`
// writes e2e/attestation.json, `mini` runs one graded mini-campaign and keeps its directory to read. All spend subscription usage, so neither runs in CI or `bun run e2e`.

const USAGE = `usage:
  bun run scripts/e2e-live.ts spike [--print | --check <baseline.jsonl> <plugin.jsonl>] [--plugin-dir <dir>] [--model <m>] [--max-budget-usd <usd>]
  bun run scripts/e2e-live.ts run --max-cost-usd <usd> --k 3 --model <m> [--ablation none|with-without] [--plugin-dir <dir>] [--evals-dir <dir>] [--out <file>]
  bun run scripts/e2e-live.ts mini --max-budget-usd <usd> --model <m> [--plugin-dir <dir>] [--dir <dir>]`;

const RELATIVE_PLUGIN_DIR = 'plugins/blackhole-claude';

const VALUE_FLAGS: Record<string, string[]> = {
  spike: ['plugin-dir', 'model', 'max-budget-usd'],
  run: ['max-cost-usd', 'k', 'model', 'ablation', 'plugin-dir', 'evals-dir', 'out'],
  mini: ['max-budget-usd', 'model', 'plugin-dir', 'dir'],
};

/** The command's flags. A typo throws: with a default in its place the command would spend usage on another run than the one asked for. */
function readFlags(command: string, argv: string[]): Flags {
  const flags = parseFlags(argv);
  const refuse = (what: string): never => {
    throw new Error(`${command}: ${what}\n${USAGE}`);
  };
  if (argv.includes('--')) refuse('unexpected argument --');
  const unknown = unknownFlagKeys(flags, VALUE_FLAGS[command]!);
  if (unknown.length) refuse(`unknown flag --${unknown.join(', --')}`);
  const bare = Object.keys(flags).find((key) => flags[key] === true);
  if (bare) refuse(`--${bare} needs a value`);
  const twice = argv.find((arg, i) => arg.startsWith('--') && argv.indexOf(arg) !== i);
  if (twice) refuse(`${twice} is given twice`);
  const stray = argv.find((arg, i) => !arg.startsWith('--') && !argv[i - 1]?.startsWith('--'));
  if (stray !== undefined) refuse(`unexpected argument ${stray}`);
  return flags;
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

/** A capture's exit code is the integer in the `.exit` file beside its `.jsonl`; a missing, empty, or non-integer file is `undefined`. */
export function readExitCode(capture: string): number | undefined {
  if (!capture.endsWith('.jsonl')) return undefined;
  const file = `${capture.slice(0, -'.jsonl'.length)}.exit`;
  if (!fs.existsSync(file)) return undefined;
  const raw = fs.readFileSync(file, 'utf8').trim();
  if (raw === '' || !/^-?\d+$/.test(raw)) return undefined;
  const code = Number(raw);
  return Number.isSafeInteger(code) ? code : undefined;
}

function checkCaptures(baseline: string, plugin: string, pluginDir: string): SpikeVerdict {
  const side = (file: string) => ({ stream: fs.readFileSync(file, 'utf8'), exitCode: readExitCode(file) });
  return evaluateSpike({ baseline: side(baseline), plugin: side(plugin), declaredEvents: declaredHookEvents(pluginDir) });
}

/** What a live run reads besides the plugin. Not all of `e2e/`: the run writes its attestation there. */
const RUN_INPUTS = ['e2e/bin', 'e2e/evals', 'e2e/live'];

/**
 * An attestation names HEAD, so the plugin that runs has to be HEAD's: built from this checkout's sources, with neither
 * edited since the commit. A plugin tree elsewhere cannot be checked and may only be attested to another file.
 */
export function assertRunsHead(repoRoot: string, pluginDir: string, outPath: string): void {
  const relative = path.relative(repoRoot, path.resolve(pluginDir));
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    if (path.resolve(outPath) !== path.join(repoRoot, ATTESTATION_REL)) return;
    throw new Error(`--plugin-dir ${pluginDir} is outside the checkout; pass --out to attest it elsewhere than ${ATTESTATION_REL}`);
  }
  const status = spawnSync('git', ['-C', repoRoot, 'status', '--porcelain', '--', relative, ...BUILD_INPUTS, ...RUN_INPUTS], { encoding: 'utf8' });
  if (status.status !== 0) throw new Error(`git status failed: ${status.stderr}`);
  if (status.stdout.trim()) throw new Error(`uncommitted changes in the plugin tree, a build input or a run input; commit them first:\n${status.stdout.trimEnd()}`);
  assertPluginBuilt(repoRoot, path.resolve(pluginDir));
}

function main(argv: string[]): number {
  const [command, ...rest] = argv;
  if (!command || !Object.hasOwn(VALUE_FLAGS, command)) {
    console.error(USAGE);
    return 2;
  }
  let print = false;
  let captures: [string, string] | null = null;
  if (command === 'spike') {
    const printAt = rest.indexOf('--print');
    const checkAt = rest.indexOf('--check');
    if (printAt >= 0 && checkAt >= 0) {
      throw new Error(`spike: --print and --check cannot be used together\n${USAGE}`);
    }
    if (printAt >= 0) {
      print = true;
      rest.splice(printAt, 1);
    }
    if (checkAt >= 0) {
      const baseline = rest[checkAt + 1];
      const plugin = rest[checkAt + 2];
      if (!baseline || !plugin || baseline.startsWith('--') || plugin.startsWith('--')) {
        throw new Error(`spike: --check needs two files: <baseline.jsonl> <plugin.jsonl>\n${USAGE}`);
      }
      rest.splice(checkAt, 3);
      captures = [baseline, plugin];
    }
  }
  const flags = readFlags(command, rest);
  const flag = (name: string): string | undefined => flags[name] as string | undefined;
  const pluginDir = flag('plugin-dir') ?? DEFAULT_PLUGIN_DIR;
  if (command === 'spike') {
    const model = flag('model') ?? 'sonnet';
    const maxBudgetUsd = 'max-budget-usd' in flags ? number(flag('max-budget-usd'), '--max-budget-usd') : 0.25;
    if (print) {
      console.log(spikePrintCommand({ pluginDir: flag('plugin-dir') ?? RELATIVE_PLUGIN_DIR, model, maxBudgetUsd }));
      return 0;
    }
    const verdict = captures ? checkCaptures(captures[0], captures[1], pluginDir) : runSpike({ pluginDir, model, maxBudgetUsd });
    console.log(verdict.pass ? 'spike: pass' : `spike: fail (${verdict.reasons.join(', ')})`);
    return verdict.pass ? 0 : 1;
  }
  if (command === 'run') {
    const k = Number(flag('k') ?? 3);
    const model = flag('model');
    if (!model) throw new Error('--model is required: pin the model the attestation names');
    const options = {
      pluginDir,
      model,
      maxCostUsd: number(flag('max-cost-usd'), '--max-cost-usd'),
      ablation: ablation(flag('ablation')),
      k,
      evalsDir: flag('evals-dir') ?? DEFAULT_EVALS_DIR,
      outPath: flag('out') ?? DEFAULT_ATTESTATION_PATH,
    };
    assertRunsHead(CHECKOUT_ROOT, pluginDir, options.outPath);
    const commit = spawnSync('git', ['-C', CHECKOUT_ROOT, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
    const attestation = runLive({ ...options, commit });
    console.log(`live run: ${attestation.verdict}${attestation.fail_reasons.length ? ` (${attestation.fail_reasons.join(', ')})` : ''}`);
    return attestation.verdict === 'pass' ? 0 : 1;
  }
  const model = flag('model');
  if (!model) throw new Error('--model is required');
  const maxBudgetUsd = number(flag('max-budget-usd'), '--max-budget-usd');
  const dir = flag('dir') ?? fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-live-mini-'));
  const run = runMiniCampaign({ pluginDir, model, maxBudgetUsd, dir });
  console.log(JSON.stringify(run, null, 2));
  return miniHeld(run) ? 0 : 1;
}

if (import.meta.main) {
  try {
    process.exit(main(process.argv.slice(2)));
  } catch (err) {
    console.error(`e2e-live: ${(err as Error).message}`);
    process.exit(2);
  }
}
