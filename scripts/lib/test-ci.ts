// Runs the repository test suite in two deterministic passes for CI (#2550):
//   1. Parallel pass (`bun test --parallel=<N>`) across every read-only/tmpdir test file,
//      excluding repo-mutating files via `--path-ignore-patterns`.
//   2. Serial pass across `SERIAL_TEST_FILES` after the parallel pass completes.
//
// Pass order matters: `scripts/verify.hooks.test.ts` (in pass 1) reads committed bundle mirrors
// straight off disk before any test invokes `bun run build`. Running repo-mutating tests in pass 2
// prevents both concurrent filesystem races against sibling workers (e.g. `scripts/e2e-live.test.ts`)
// and premature mirror regeneration before `verify.hooks.test.ts` runs.
import { parseFlags, unknownFlagKeys } from './argv-flags.ts';

export const TEST_TIMEOUT_MS = 60_000;
export const DEFAULT_WORKERS = 4;

/**
 * Test files that mutate the repo checkout tree in-place and must never overlap with parallel
 * workers reading from the checkout:
 * - `scripts/build.test.ts`: runs `bun run scripts/build.ts` in-place and writes transient
 *   fixtures under `src/`, `scripts/checks/`, and `.claude/skills/`.
 * - `scripts/verify.runner.test.ts`: spawns `bun run scripts/verify.ts` without `VERIFY_SKIP_BUILD`,
 *   which invokes `runFullBuildOnce()` (`bun run build`) in-place against the repo checkout.
 */
export const SERIAL_TEST_FILES: readonly string[] = [
  'scripts/build.test.ts',
  'scripts/verify.runner.test.ts',
];

const KNOWN_FLAGS = ['workers', 'cap-env'];
const USAGE = 'Usage: bun run scripts/lib/test-ci.ts [--workers <N>] [--cap-env <ENV_VAR>]';

export const parsePositiveInt = (raw: string | undefined): number | undefined => {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (!/^[1-9]\d*$/.test(trimmed)) return undefined;
  return Number.parseInt(trimmed, 10);
};

export interface ResolveWorkersOptions {
  workersFlag?: string;
  capEnvName?: string;
  env?: Record<string, string | undefined>;
  defaultWorkers?: number;
}

export const resolveWorkers = ({
  workersFlag,
  capEnvName,
  env = process.env,
  defaultWorkers = DEFAULT_WORKERS,
}: ResolveWorkersOptions = {}): number => {
  let workers = defaultWorkers;
  if (workersFlag !== undefined) {
    const parsed = parsePositiveInt(workersFlag);
    if (parsed === undefined) {
      throw new Error(`Invalid --workers value "${workersFlag}" (expected positive integer)`);
    }
    workers = parsed;
  }
  if (capEnvName !== undefined) {
    const cap = parsePositiveInt(env[capEnvName]);
    if (cap !== undefined) workers = Math.min(workers, cap);
  }
  return workers;
};

export const buildParallelCommand = (
  workers: number,
  serialFiles: readonly string[] = SERIAL_TEST_FILES,
  timeoutMs = TEST_TIMEOUT_MS,
): string[] => [
  'bun',
  'test',
  '--timeout',
  String(timeoutMs),
  `--parallel=${workers}`,
  ...serialFiles.flatMap((file) => ['--path-ignore-patterns', file]),
];

export const buildSerialCommand = (
  serialFiles: readonly string[] = SERIAL_TEST_FILES,
  timeoutMs = TEST_TIMEOUT_MS,
): string[] => ['bun', 'test', '--timeout', String(timeoutMs), ...serialFiles];

export interface RunTestCiDeps {
  spawn?: (cmd: string[]) => number;
  env?: Record<string, string | undefined>;
  log?: (line: string) => void;
  error?: (line: string) => void;
}

const defaultSpawn = (cmd: string[]): number => {
  const proc = Bun.spawnSync(cmd, { stdio: ['inherit', 'inherit', 'inherit'] });
  return proc.exitCode ?? 1;
};

export const runTestCi = (argv: string[], deps: RunTestCiDeps = {}): number => {
  const spawn = deps.spawn ?? defaultSpawn;
  const env = deps.env ?? process.env;
  const log = deps.log ?? console.log;
  const error = deps.error ?? console.error;

  const flags = parseFlags(argv);
  const unknown = unknownFlagKeys(flags, KNOWN_FLAGS);
  if (unknown.length > 0) {
    error(`Unknown flag(s): ${unknown.map((k) => `--${k}`).join(', ')}\n${USAGE}`);
    return 2;
  }

  const workersRaw = flags.workers;
  if (workersRaw === true) {
    error(`--workers requires a positive integer value\n${USAGE}`);
    return 2;
  }
  const capEnvRaw = flags['cap-env'];
  if (capEnvRaw === true) {
    error(`--cap-env requires an environment variable name\n${USAGE}`);
    return 2;
  }

  let workers: number;
  try {
    workers = resolveWorkers({ workersFlag: workersRaw, capEnvName: capEnvRaw, env });
  } catch (err) {
    error(`${err instanceof Error ? err.message : String(err)}\n${USAGE}`);
    return 2;
  }

  const parallelCmd = buildParallelCommand(workers);
  log(`[test-ci] pass 1/2 (parallel=${workers}): ${parallelCmd.join(' ')}`);
  const parallelCode = spawn(parallelCmd);
  if (parallelCode !== 0) return parallelCode;

  const serialCmd = buildSerialCommand();
  log(`[test-ci] pass 2/2 (serial): ${serialCmd.join(' ')}`);
  return spawn(serialCmd);
};

if (import.meta.main) {
  process.exit(runTestCi(process.argv.slice(2)));
}
