// Runs the repository test suite in two deterministic passes for CI (#2550):
//   1. Parallel pass (`bun test --parallel=<N>`) across every read-only/tmpdir test file,
//      excluding repo-mutating files via `--path-ignore-patterns`.
//   2. Serial pass across `SERIAL_TEST_FILES` after the parallel pass completes.
// Each pass is bounded by `PASS_TIMEOUT_MS`.
//
// Pass order matters: `scripts/verify.hooks.test.ts` (in pass 1) reads committed bundle mirrors
// straight off disk before any test invokes `bun run build`. Running repo-mutating tests in pass 2
// prevents both concurrent filesystem races against sibling workers (e.g. `scripts/e2e-live.test.ts`)
// and premature mirror regeneration before `verify.hooks.test.ts` runs.
import { spawn as spawnChild, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import { parseFlags, unknownFlagKeys } from './argv-flags.ts';

export const TEST_TIMEOUT_MS = 60_000;
export const DEFAULT_WORKERS = 4;
/**
 * Wall-clock bound on each pass. A pass takes 45-70 s on ubuntu and up to about 3 min on the macOS pool.
 * A pass can stall without any test failing (a wedged worker, see `buildParallelCommand`), which bun's
 * per-test `--timeout` never sees; this bound fails the pass well inside the 25-minute job timeout, with a dump
 * that names the stuck process. It sits at about 3x the slowest observed pass, so a slow runner is not mistaken for a stall.
 */
export const PASS_TIMEOUT_MS = 600_000;
/** Exit code of a pass killed by `PASS_TIMEOUT_MS`, the `timeout(1)` convention. */
export const PASS_TIMEOUT_EXIT = 124;

/**
 * Test files kept out of the parallel pass. A file that replaces a module with `mock.module` runs here because the
 * parallel workers do not isolate files (`buildParallelCommand`), so the replacement would last for every later file
 * the same worker runs; the serial pass confines it to this list:
 * - `scripts/verify.design-track.test.ts`: swaps `scripts/lib/build/content.ts` for a pass-through.
 *
 * The others mutate the repo checkout tree in-place and must never overlap with parallel workers reading from it:
 * - `scripts/build.test.ts`: runs `bun run scripts/build.ts` in-place and writes transient
 *   fixtures under `src/`, `scripts/checks/`, and `.claude/skills/`.
 * - `scripts/verify.runner.test.ts`: spawns `bun run scripts/verify.ts` without `VERIFY_SKIP_BUILD`,
 *   which invokes `runFullBuildOnce()` (`bun run build`) in-place against the repo checkout.
 */
export const SERIAL_TEST_FILES: readonly string[] = [
  'scripts/build.test.ts',
  'scripts/verify.runner.test.ts',
  'scripts/verify.design-track.test.ts',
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
  // `--parallel` implies `--isolate`. On ubuntu (bun 1.4.2) an isolated worker intermittently misses a spawned
  // child's exit: the child stays a zombie and the worker's main thread spins forever, so the pass never ends.
  // Without isolation a worker keeps one global across the files it runs.
  '--no-isolate',
  ...serialFiles.flatMap((file) => ['--path-ignore-patterns', file]),
];

export const buildSerialCommand = (
  serialFiles: readonly string[] = SERIAL_TEST_FILES,
  timeoutMs = TEST_TIMEOUT_MS,
): string[] => ['bun', 'test', '--timeout', String(timeoutMs), ...serialFiles];

export interface RunTestCiDeps {
  spawn?: (cmd: string[], timeoutMs: number) => Promise<number> | number;
  env?: Record<string, string | undefined>;
  log?: (line: string) => void;
  error?: (line: string) => void;
}

const capture = (cmd: string, args: string[]): string => {
  const out = spawnSync(cmd, args, { encoding: 'utf8', timeout: 10_000 });
  return `${out.stdout ?? ''}${out.stderr ?? ''}`.trimEnd() || `(${cmd} printed nothing, status ${out.status})`;
};

interface PsRow {
  pid: number;
  ppid: number;
}

/** Every process descending from `root`, `root` included. bun's test workers lead their own process groups. */
export const descendantPids = (rows: readonly PsRow[], root: number): number[] => {
  const found = [root];
  for (let i = 0; i < found.length; i++) {
    for (const row of rows) if (row.ppid === found[i] && !found.includes(row.pid)) found.push(row.pid);
  }
  return found;
};

const parsePs = (table: string): PsRow[] =>
  table
    .split('\n')
    .slice(1)
    .map((row) => row.trim().split(/\s+/).map(Number))
    .filter((cols) => cols.length >= 2 && cols.slice(0, 2).every(Number.isInteger))
    .map(([pid, ppid]) => ({ pid, ppid }));

const readProc = (rel: string): string => {
  try {
    return fs.readFileSync(`/proc/${rel}`, 'utf8').trim();
  } catch (err) {
    return `(unreadable: ${(err as NodeJS.ErrnoException).code ?? String(err)})`;
  }
};

/**
 * What a stalled pass leaves running, so the log names the stuck process: the whole process table, then for
 * every process descending from the pass its cwd, open files and each thread's state and wait channel.
 */
export const describeStall = (leader: number): { report: string; pids: number[] } => {
  const table = capture('ps', ['-eo', 'pid,ppid,pgid,etime,stat,args']);
  const pids = descendantPids(parsePs(table), leader);
  const lines = [`[test-ci] stalled pass, leader ${leader}, descendants ${pids.join(' ')}:`, table];
  if (!fs.existsSync('/proc')) return { report: lines.join('\n'), pids };
  for (const pid of pids) {
    lines.push(`[test-ci] pid ${pid} cwd: ${capture('readlink', [`/proc/${pid}/cwd`])}`);
    let tids: string[] = [];
    try {
      tids = fs.readdirSync(`/proc/${pid}/task`);
    } catch (err) {
      lines.push(`[test-ci] pid ${pid} threads unreadable: ${(err as NodeJS.ErrnoException).code ?? String(err)}`);
    }
    for (const tid of tids) {
      const stat = readProc(`${pid}/task/${tid}/stat`);
      const state = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[0];
      lines.push(`[test-ci]   thread ${tid} ${readProc(`${pid}/task/${tid}/comm`)} state ${state} wchan ${readProc(`${pid}/task/${tid}/wchan`)}`);
    }
    lines.push(capture('ls', ['-l', `/proc/${pid}/fd`]));
  }
  return { report: lines.join('\n'), pids };
};

const killQuietly = (target: number, signal: NodeJS.Signals): void => {
  try {
    process.kill(target, signal);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ESRCH') throw err;
  }
};

/** Signals the pass's process group, then every descendant outside it (bun's workers lead groups of their own). */
const killTree = (leader: number, signal: NodeJS.Signals, pids?: readonly number[]): void => {
  const targets = pids ?? descendantPids(parsePs(capture('ps', ['-eo', 'pid,ppid'])), leader);
  killQuietly(-leader, signal);
  for (const pid of targets) killQuietly(pid, signal);
};

/** Runs `cmd` as the leader of its own process group; a stall kills that group and every descendant outside it. */
export const spawnBounded = async (
  cmd: string[],
  timeoutMs: number,
  error: (line: string) => void = console.error,
): Promise<number> => {
  const child = spawnChild(cmd[0], cmd.slice(1), { stdio: 'inherit', detached: true });
  const failed = new Promise<number>((resolve) =>
    child.once('error', (err) => {
      error(`[test-ci] could not run ${cmd.join(' ')}: ${err.message}`);
      resolve(1);
    }),
  );
  const pgid = child.pid;
  if (pgid === undefined) return failed;
  const forward = (signal: NodeJS.Signals) => () => {
    try {
      killTree(pgid, signal);
    } finally {
      process.exit(128 + (signal === 'SIGINT' ? 2 : 15));
    }
  };
  const onInt = forward('SIGINT');
  const onTerm = forward('SIGTERM');
  process.once('SIGINT', onInt);
  process.once('SIGTERM', onTerm);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stalled = new Promise<'stalled'>((resolve) => {
    timer = setTimeout(() => resolve('stalled'), timeoutMs);
  });
  const exited = new Promise<number>((resolve) => child.once('exit', (code) => resolve(code ?? 1)));
  const outcome = await Promise.race([exited, failed, stalled]);
  clearTimeout(timer);
  process.off('SIGINT', onInt);
  process.off('SIGTERM', onTerm);
  if (outcome !== 'stalled') return outcome;
  error(`[test-ci] pass still running after ${timeoutMs} ms, killing it: ${cmd.join(' ')}`);
  const stall = describeStall(pgid);
  error(stall.report);
  killTree(pgid, 'SIGKILL', stall.pids);
  await exited;
  return PASS_TIMEOUT_EXIT;
};

export const runTestCi = async (argv: string[], deps: RunTestCiDeps = {}): Promise<number> => {
  const spawn = deps.spawn ?? spawnBounded;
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
  const parallelCode = await spawn(parallelCmd, PASS_TIMEOUT_MS);
  if (parallelCode !== 0) return parallelCode;

  const serialCmd = buildSerialCommand();
  log(`[test-ci] pass 2/2 (serial): ${serialCmd.join(' ')}`);
  return spawn(serialCmd, PASS_TIMEOUT_MS);
};

if (import.meta.main) {
  process.exit(await runTestCi(process.argv.slice(2)));
}
