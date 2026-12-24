// Runs the repository test suite in two deterministic passes for CI (#2550):
//   1. Parallel pass (`bun test --parallel=<N>`) across every read-only/tmpdir test file,
//      excluding repo-mutating files via `--path-ignore-patterns`.
//   2. Serial pass across `SERIAL_TEST_FILES` after the parallel pass completes.
// Each pass is bounded by `PASS_TIMEOUT_MS`. `--pass` runs one of them alone and `--shard` a part of the parallel one,
// so CI can spread them over jobs, each with its own checkout.
//
// Pass order matters: `scripts/verify.hooks.test.ts` (in pass 1) reads committed bundle mirrors
// straight off disk before any test invokes `bun run build`. Running repo-mutating tests in pass 2
// prevents both concurrent filesystem races against sibling workers (e.g. `scripts/e2e-live.test.ts`)
// and premature mirror regeneration before `verify.hooks.test.ts` runs.
import { spawn as spawnChild, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { parseFlags, unknownFlagKeys } from './argv-flags.ts';

export const TEST_TIMEOUT_MS = 60_000;
export const DEFAULT_WORKERS = 4;
/**
 * Wall-clock bound on each pass. A pass takes 45-70 s on ubuntu and up to about 3 min on the macOS pool.
 * A pass can stall without any test failing (a test worker that never exits, as bun 1.4.2's spawnSync
 * spin did), which bun's per-test `--timeout` never sees; this bound fails the pass well inside the
 * 25-minute job timeout, with a dump that names the stuck process. It sits at about 3x the slowest
 * observed pass, so a slow runner is not mistaken for a stall.
 */
export const PASS_TIMEOUT_MS = 600_000;
/** Exit code of a pass killed by `PASS_TIMEOUT_MS`, the `timeout(1)` convention. */
export const PASS_TIMEOUT_EXIT = 124;
/** How long a killed pass may take to report its exit. The event can be missed, so the wait for it is bounded too. */
export const KILL_GRACE_MS = 5_000;
/** How often a running pass is checked for having ended without an exit event. */
export const EXIT_POLL_MS = 1_000;
/** How long the exit event of a pass that has ended may still take before it counts as lost. */
export const LOST_EXIT_GRACE_MS = 5_000;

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
  pgid: number;
}

/** Every process descending from `root`, `root` included. bun's test workers lead their own process groups. */
export const descendantPids = (rows: readonly Omit<PsRow, 'pgid'>[], root: number): number[] => {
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
    .filter((cols) => cols.length >= 3 && cols.slice(0, 3).every(Number.isInteger))
    .map(([pid, ppid, pgid]) => ({ pid, ppid, pgid }));

/**
 * The rows of a `pid,ppid,pgid,stat` table without its zombies: a zombie has ended and only waits for its parent to read
 * its exit. A `Z` with an `l` stays: its main thread ended, but others still run.
 */
export const runningRows = (table: string): PsRow[] =>
  parsePs(
    table
      .split('\n')
      .filter((row) => !/^\s*(?:\d+\s+){3}Z(?!\S*l)/.test(row))
      .join('\n'),
  );

export const psRows = (): PsRow[] => runningRows(capture('ps', ['-eo', 'pid,ppid,pgid,stat']));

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

/** An ended target is no error: `ESRCH`, or macOS's `EPERM` for a group whose members have ended but are not reaped yet. */
const killQuietly = (target: number, signal: NodeJS.Signals): void => {
  try {
    process.kill(target, signal);
  } catch (err) {
    if (!['ESRCH', 'EPERM'].includes((err as NodeJS.ErrnoException).code ?? '')) throw err;
  }
};

/** Signals the pass's process group, then every descendant outside it (bun's workers lead groups of their own). */
const killTree = (leader: number, signal: NodeJS.Signals, pids?: readonly number[]): void => {
  const targets = pids ?? descendantPids(psRows(), leader);
  killQuietly(-leader, signal);
  for (const pid of targets) killQuietly(pid, signal);
};

/**
 * Kills what a dead leader left in its group, with the descendants of each member. A live process with the leader's pid
 * is a stranger that got the number again, so its group is left alone.
 */
const killOrphans = (leader: number, error: (line: string) => void): void => {
  const rows = psRows();
  if (rows.some((r) => r.pid === leader)) return;
  const members = rows.filter((r) => r.pgid === leader).flatMap((r) => descendantPids(rows, r.pid));
  if (members.length === 0) return;
  error(`[test-ci] the pass died before its command did, killing what it left: pid ${members.join(', ')}`);
  killTree(leader, 'SIGKILL', members);
};

/** `cmd` under a shell that writes its exit code to `record`. Windows has no `sh` to rely on and runs `cmd` as it is. */
export const wrapCommand = (cmd: readonly string[], record: string, platform: string = process.platform): string[] =>
  platform === 'win32' ? [...cmd] : ['sh', '-c', '"$@"; code=$?; printf "%s\\n" "$code" > "$0"; exit "$code"', record, ...cmd];

/** The exit code in a complete record. A shell killed while writing leaves no newline, and that is no result. */
export const readRecordedExit = (text: string): number | undefined => (/^\d+\n$/.test(text) ? Number.parseInt(text, 10) : undefined);

const isGone = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return false;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ESRCH';
  }
};

export interface SpawnBoundedOptions {
  start?: typeof spawnChild;
  graceMs?: number;
  pollMs?: number;
  lostGraceMs?: number;
}

/**
 * Runs `cmd` as the leader of its own process group; a stall kills that group and every descendant outside it.
 *
 * bun can lose a child's exit event on macOS: the process is gone and reaped, and no event ever comes. So the end of
 * a pass is also read from the exit code its wrapper records, and a pass only counts as passed on an event or a
 * record of 0.
 */
export const spawnBounded = async (
  cmd: string[],
  timeoutMs: number,
  error: (line: string) => void = console.error,
  options: SpawnBoundedOptions = {},
): Promise<number> => {
  const recordDir = fs.mkdtempSync(path.join(os.tmpdir(), 'test-ci-'));
  try {
    return await runBounded(cmd, path.join(recordDir, 'exit-code'), timeoutMs, error, options);
  } finally {
    fs.rmSync(recordDir, { recursive: true, force: true });
  }
};

const runBounded = async (
  cmd: string[],
  record: string,
  timeoutMs: number,
  error: (line: string) => void,
  { start = spawnChild, graceMs = KILL_GRACE_MS, pollMs = EXIT_POLL_MS, lostGraceMs = LOST_EXIT_GRACE_MS }: SpawnBoundedOptions,
): Promise<number> => {
  // A command that does not exist is started bare, so that it fails to start instead of failing inside the shell.
  const wrapped = process.platform !== 'win32' && Bun.which(cmd[0]) !== null;
  const [file, ...args] = wrapped ? wrapCommand(cmd, record) : cmd;
  const child = start(file, args, { stdio: 'inherit', detached: true });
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
  const recorded = (): number | undefined => (fs.existsSync(record) ? readRecordedExit(fs.readFileSync(record, 'utf8')) : undefined);
  let poll: ReturnType<typeof setTimeout> | undefined;
  const ended = new Promise<'ended'>((resolve) => {
    const check = (): void => {
      const over = recorded() !== undefined || isGone(pgid);
      poll = over ? setTimeout(() => resolve('ended'), lostGraceMs) : setTimeout(check, pollMs);
    };
    poll = setTimeout(check, pollMs);
  });
  const outcome = await Promise.race([exited, failed, ended, stalled]);
  clearTimeout(timer);
  clearTimeout(poll);
  process.off('SIGINT', onInt);
  process.off('SIGTERM', onTerm);
  const code = recorded();
  // Without a record the wrapper died before its command did, so the command may still run.
  if (wrapped && code === undefined && outcome !== 'stalled') killOrphans(pgid, error);
  if (typeof outcome === 'number') return outcome;
  if (code !== undefined || outcome === 'ended') {
    child.unref();
    const result = code === undefined ? 'no exit code was recorded, so its result is unknown and it fails' : `its recorded exit code is ${code}`;
    error(`[test-ci] the pass ended but its exit event was lost (pid ${pgid}): ${result}`);
    return code ?? 1;
  }
  error(`[test-ci] pass still running after ${timeoutMs} ms, killing it: ${cmd.join(' ')}`);
  const stall = describeStall(pgid);
  error(stall.report);
  killTree(pgid, 'SIGKILL', stall.pids);
  let grace: ReturnType<typeof setTimeout> | undefined;
  const gone = await Promise.race([exited.then(() => true), new Promise<false>((resolve) => (grace = setTimeout(() => resolve(false), graceMs)))]);
  clearTimeout(grace);
  if (!gone) {
    child.unref();
    error(`[test-ci] no exit event ${graceMs} ms after the kill, giving up on pid ${pgid}`);
  }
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

  const { pass, shard } = flags;
  const refused = selectionError(pass, shard);
  if (refused) {
    error(`${refused}\n${USAGE}`);
    return 2;
  }

  if (pass !== 'serial') {
    const parallelCmd = buildParallelCommand(workers, SERIAL_TEST_FILES, TEST_TIMEOUT_MS, typeof shard === 'string' ? shard : undefined);
    log(`[test-ci] pass 1/2 (parallel=${workers}): ${parallelCmd.join(' ')}`);
    const parallelCode = await spawn(parallelCmd, PASS_TIMEOUT_MS);
    if (parallelCode !== 0 || pass === 'parallel') return parallelCode;
  }

  const serialCmd = buildSerialCommand();
  log(`[test-ci] pass 2/2 (serial): ${serialCmd.join(' ')}`);
  return spawn(serialCmd, PASS_TIMEOUT_MS);
};

if (import.meta.main) {
  process.exit(await runTestCi(process.argv.slice(2)));
}
