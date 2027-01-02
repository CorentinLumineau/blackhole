// Runs the repository test suite in two deterministic passes for CI (#2550):
//   1. Parallel pass (`bun test --parallel=<N>`) across every read-only/tmpdir test file,
//      excluding repo-mutating files via `--path-ignore-patterns`.
//   2. Serial pass across `SERIAL_TEST_FILES` after the parallel pass completes.
// Sharded parallel passes and the serial pass are bounded by `PASS_TIMEOUT_MS`; the unsharded parallel pass uses
// `UNSHARDED_PARALLEL_IDLE_TIMEOUT_MS` (3-minute silence watchdog) plus `UNSHARDED_PARALLEL_TIMEOUT_MS` (35-minute
// upper bound). `--pass` runs one pass alone and `--shard` a part of the parallel one, so CI can spread them over
// jobs, each with its own checkout.
//
// Pass order matters: `scripts/verify.hooks.test.ts` (in pass 1) reads committed bundle mirrors
// straight off disk before any test invokes `bun run build`. Running repo-mutating tests in pass 2
// prevents both concurrent filesystem races against sibling workers (e.g. `scripts/e2e-live.test.ts`)
// and premature mirror regeneration before `verify.hooks.test.ts` runs.
import { parseFlags, unknownFlagKeys } from './argv-flags.ts';
import { spawnBounded } from './test-ci.process.ts';

export {
  EXIT_POLL_MS,
  KILL_GRACE_MS,
  LOST_EXIT_GRACE_MS,
  PASS_TIMEOUT_EXIT,
  descendantPids,
  describeStall,
  psRows,
  readRecordedExit,
  runningRows,
  spawnBounded,
  wrapCommand,
  type SpawnBoundedOptions,
} from './test-ci.process.ts';

export const TEST_TIMEOUT_MS = 60_000;
export const DEFAULT_WORKERS = 4;
/**
 * Wall-clock bound on a sharded parallel pass or the serial pass (10 minutes). A sharded pass
 * takes 45-70 s on ubuntu; a stall (a test worker that never exits, which bun's per-test
 * `--timeout` never sees) is killed with exit 124 and a process dump well inside the job timeout.
 */
export const PASS_TIMEOUT_MS = 600_000;

/**
 * Fixed upper bound on an unsharded parallel pass (35 minutes, #4137). Running the whole parallel
 * suite in one job (as `verify-macos` does on the shared Mac mini) can exceed 20 min when several
 * jobs share the host; paired with `UNSHARDED_PARALLEL_IDLE_TIMEOUT_MS`, active passes are allowed
 * up to 35 minutes while still staying strictly below `verify-macos`'s 50-minute job timeout.
 */
export const UNSHARDED_PARALLEL_TIMEOUT_MS = 2_100_000;

/**
 * Silence bound on an unsharded parallel pass (3 minutes, #4137). A wedged pass that prints no
 * stdout or stderr output for 3 minutes is killed with exit 124 and a process dump long before the
 * 35-minute upper bound.
 */
export const UNSHARDED_PARALLEL_IDLE_TIMEOUT_MS = 180_000;

/** Chooses the pass timeout: unsharded parallel passes get `UNSHARDED_PARALLEL_TIMEOUT_MS`, sharded parallel and serial passes keep `PASS_TIMEOUT_MS`. */
export const passTimeoutMs = (pass: 'parallel' | 'serial', shard?: string): number =>
  pass === 'parallel' && shard === undefined ? UNSHARDED_PARALLEL_TIMEOUT_MS : PASS_TIMEOUT_MS;

/** Chooses the pass idle timeout: unsharded parallel passes get `UNSHARDED_PARALLEL_IDLE_TIMEOUT_MS`; sharded parallel and serial passes have no idle watchdog. */
export const passIdleTimeoutMs = (pass: 'parallel' | 'serial', shard?: string): number | undefined =>
  pass === 'parallel' && shard === undefined ? UNSHARDED_PARALLEL_IDLE_TIMEOUT_MS : undefined;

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

/**
 * Milliseconds per test file, by which bun splits the shards evenly and starts the slowest file first. A file without an
 * entry counts as the median and an entry without a file is ignored, so the list may lag behind the suite. It is
 * committed because all shards of a run must split by the same numbers, or a file could run in none of them.
 * To measure again: add `--update-timings` to the command that `--pass parallel` prints, so that the serial files stay out.
 */
export const TIMINGS_FILE = 'fixtures/test-timings.json';

const KNOWN_FLAGS = ['workers', 'cap-env', 'pass', 'shard'];
const USAGE = 'Usage: bun run scripts/lib/test-ci.ts [--workers <N>] [--cap-env <ENV_VAR>] [--pass parallel [--shard <i>/<n>] | --pass serial]';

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
  shard?: string,
): string[] => [
  'bun',
  'test',
  '--timeout',
  String(timeoutMs),
  `--parallel=${workers}`,
  `--timings=${TIMINGS_FILE}`,
  ...(shard === undefined ? [] : [`--shard=${shard}`]),
  ...serialFiles.flatMap((file) => ['--path-ignore-patterns', file]),
];

export const buildSerialCommand = (
  serialFiles: readonly string[] = SERIAL_TEST_FILES,
  timeoutMs = TEST_TIMEOUT_MS,
): string[] => ['bun', 'test', '--timeout', String(timeoutMs), ...serialFiles];

/** `<i>/<n>` with 1 <= i <= n. */
const isShard = (raw: string): boolean => {
  const [index, total, ...rest] = raw.split('/').map(parsePositiveInt);
  return rest.length === 0 && index !== undefined && total !== undefined && index <= total;
};

/** Why the pass selection is refused, or null. A shard covers the parallel pass only, so it must name that pass. */
const selectionError = (pass: string | true | undefined, shard: string | true | undefined): string | null => {
  if (pass !== undefined && pass !== 'parallel' && pass !== 'serial') return '--pass takes parallel or serial';
  if (shard === undefined) return null;
  if (pass !== 'parallel') return '--shard needs --pass parallel';
  return shard !== true && isShard(shard) ? null : '--shard takes <i>/<n> with 1 <= i <= n';
};

export interface RunTestCiDeps {
  spawn?: (cmd: string[], timeoutMs: number, idleTimeoutMs?: number) => Promise<number> | number;
  env?: Record<string, string | undefined>;
  log?: (line: string) => void;
  error?: (line: string) => void;
  parallelCommand?: (workers: number, shard?: string) => string[];
  serialCommand?: () => string[];
  timeoutMs?: (pass: 'parallel' | 'serial', shard?: string) => number;
  idleTimeoutMs?: (pass: 'parallel' | 'serial', shard?: string) => number | undefined;
}

export const runTestCi = async (argv: string[], deps: RunTestCiDeps = {}): Promise<number> => {
  const env = deps.env ?? process.env;
  const log = deps.log ?? console.log;
  const error = deps.error ?? console.error;
  const makeParallelCommand =
    deps.parallelCommand ?? ((w: number, s?: string) => buildParallelCommand(w, SERIAL_TEST_FILES, TEST_TIMEOUT_MS, s));
  const makeSerialCommand = deps.serialCommand ?? (() => buildSerialCommand());
  const resolveTimeout = deps.timeoutMs ?? passTimeoutMs;
  const resolveIdleTimeout = deps.idleTimeoutMs ?? passIdleTimeoutMs;
  const spawn =
    deps.spawn ??
    ((cmd: string[], timeoutMs: number, idleTimeoutMs?: number) =>
      spawnBounded(cmd, timeoutMs, error, idleTimeoutMs === undefined ? {} : { idleTimeoutMs }));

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

  const { pass, shard } = flags;
  const refused = selectionError(pass, shard);
  if (refused) {
    error(`${refused}\n${USAGE}`);
    return 2;
  }

  const shardArg = typeof shard === 'string' ? shard : undefined;
  if (pass !== 'serial') {
    const parallelCmd = makeParallelCommand(workers, shardArg);
    log(`[test-ci] pass 1/2 (parallel=${workers}): ${parallelCmd.join(' ')}`);
    const parallelCode = await spawn(parallelCmd, resolveTimeout('parallel', shardArg), resolveIdleTimeout('parallel', shardArg));
    if (parallelCode !== 0 || pass === 'parallel') return parallelCode;
  }

  const serialCmd = makeSerialCommand();
  log(`[test-ci] pass 2/2 (serial): ${serialCmd.join(' ')}`);
  return spawn(serialCmd, resolveTimeout('serial'), resolveIdleTimeout('serial'));
};

if (import.meta.main) {
  process.exit(await runTestCi(process.argv.slice(2)));
}
