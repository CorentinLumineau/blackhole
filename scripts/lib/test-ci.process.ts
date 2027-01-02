// Low-level OS process-table inspection, `/proc` stall diagnostics, orphan cleanup, and bounded
// detached process-group execution.
import { spawn as spawnChild, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/** Exit code of a pass killed by `PASS_TIMEOUT_MS`, the `timeout(1)` convention. */
export const PASS_TIMEOUT_EXIT = 124;
/** How long a killed pass may take to report its exit. The event can be missed, so the wait for it is bounded too. */
export const KILL_GRACE_MS = 5_000;
/** How often a running pass is checked for having ended without an exit event. */
export const EXIT_POLL_MS = 1_000;
/** How long the exit event of a pass that has ended may still take before it counts as lost. */
export const LOST_EXIT_GRACE_MS = 5_000;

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
  /** Kill the pass if it produces no stdout or stderr output for this many ms. Omit to inherit stdio without an idle watchdog. */
  idleTimeoutMs?: number;
  /** Destination for forwarded stdout chunks when `idleTimeoutMs` is set (defaults to `process.stdout`). */
  stdout?: { write(chunk: Uint8Array | string): unknown };
  /** Destination for forwarded stderr chunks when `idleTimeoutMs` is set (defaults to `process.stderr`). */
  stderr?: { write(chunk: Uint8Array | string): unknown };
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
  {
    start = spawnChild,
    graceMs = KILL_GRACE_MS,
    pollMs = EXIT_POLL_MS,
    lostGraceMs = LOST_EXIT_GRACE_MS,
    idleTimeoutMs,
    stdout = process.stdout,
    stderr = process.stderr,
  }: SpawnBoundedOptions,
): Promise<number> => {
  // A command that does not exist is started bare, so that it fails to start instead of failing inside the shell.
  const wrapped = process.platform !== 'win32' && Bun.which(cmd[0]) !== null;
  const [file, ...args] = wrapped ? wrapCommand(cmd, record) : cmd;
  const child = start(file, args, {
    stdio: idleTimeoutMs === undefined ? 'inherit' : ['inherit', 'pipe', 'pipe'],
    detached: true,
  });
  const destroyPipes = (): void => {
    child.stdout?.destroy();
    child.stderr?.destroy();
  };
  const failed = new Promise<number>((resolve) =>
    child.once('error', (err) => {
      destroyPipes();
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
  let settled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stalled = new Promise<'stalled'>((resolve) => {
    timer = setTimeout(() => resolve('stalled'), timeoutMs);
  });
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let idleResolve: ((value: 'idle') => void) | undefined;
  const idle =
    idleTimeoutMs === undefined
      ? new Promise<never>(() => {})
      : new Promise<'idle'>((resolve) => {
          idleResolve = resolve;
          idleTimer = setTimeout(() => resolve('idle'), idleTimeoutMs);
        });
  const resetIdle = (): void => {
    if (settled || idleTimeoutMs === undefined || idleResolve === undefined) return;
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => idleResolve?.('idle'), idleTimeoutMs);
  };
  const forwardStream = (
    stream: NodeJS.ReadableStream | null,
    target: { write(chunk: Uint8Array | string): unknown },
  ): void => {
    if (!stream) return;
    stream.on('error', () => {});
    stream.on('data', (chunk: Buffer | string) => {
      target.write(chunk);
      resetIdle();
    });
  };
  if (idleTimeoutMs !== undefined) {
    forwardStream(child.stdout, stdout);
    forwardStream(child.stderr, stderr);
  }
  const exited = new Promise<number>((resolve) => child.once('exit', (code) => resolve(code ?? 1)));
  const closed = new Promise<void>((resolve) => child.once('close', () => resolve()));
  const recorded = (): number | undefined => (fs.existsSync(record) ? readRecordedExit(fs.readFileSync(record, 'utf8')) : undefined);
  let poll: ReturnType<typeof setTimeout> | undefined;
  const ended = new Promise<'ended'>((resolve) => {
    const check = (): void => {
      const over = recorded() !== undefined || isGone(pgid);
      poll = over ? setTimeout(() => resolve('ended'), lostGraceMs) : setTimeout(check, pollMs);
    };
    poll = setTimeout(check, pollMs);
  });
  const outcome = await Promise.race([exited, failed, ended, stalled, idle]);
  settled = true;
  clearTimeout(timer);
  clearTimeout(idleTimer);
  clearTimeout(poll);
  process.off('SIGINT', onInt);
  process.off('SIGTERM', onTerm);
  const timedOut = outcome === 'stalled' || outcome === 'idle';
  const code = recorded();
  // Without a record the wrapper died before its command did, so the command may still run.
  if (wrapped && code === undefined && !timedOut) killOrphans(pgid, error);
  if (typeof outcome === 'number') {
    if (idleTimeoutMs !== undefined) {
      let drain: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([closed, new Promise<void>((resolve) => (drain = setTimeout(resolve, 50)))]);
      clearTimeout(drain);
      destroyPipes();
    }
    return outcome;
  }
  if (code !== undefined || outcome === 'ended') {
    destroyPipes();
    child.unref();
    const result = code === undefined ? 'no exit code was recorded, so its result is unknown and it fails' : `its recorded exit code is ${code}`;
    error(`[test-ci] the pass ended but its exit event was lost (pid ${pgid}): ${result}`);
    return code ?? 1;
  }
  error(
    outcome === 'idle'
      ? `[test-ci] pass produced no output for ${idleTimeoutMs} ms, killing it: ${cmd.join(' ')}`
      : `[test-ci] pass still running after ${timeoutMs} ms, killing it: ${cmd.join(' ')}`,
  );
  const stall = describeStall(pgid);
  error(stall.report);
  killTree(pgid, 'SIGKILL', stall.pids);
  let grace: ReturnType<typeof setTimeout> | undefined;
  const gone = await Promise.race([exited.then(() => true), new Promise<false>((resolve) => (grace = setTimeout(() => resolve(false), graceMs)))]);
  clearTimeout(grace);
  destroyPipes();
  if (!gone) {
    child.unref();
    error(`[test-ci] no exit event ${graceMs} ms after the kill, giving up on pid ${pgid}`);
  }
  return PASS_TIMEOUT_EXIT;
};
