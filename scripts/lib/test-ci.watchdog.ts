// Synchronous fd-level output forwarding and silence watchdog for bounded CI passes.
// Writes directly to fds 1 and 2 via `fs.writeSync` without ever touching `process.stdout` or
// `process.stderr`: under Bun, merely accessing those getters sets `O_NONBLOCK` on the shared
// inherited descriptors, causing slow downstream readers to fail children with `EAGAIN`.
// Trade-off: synchronous `fs.writeSync` blocks the event loop during each write; if a downstream
// reader stops draining altogether, timers and signal handlers wait until it resumes or the CI job
// timeout fires. While a slow reader is still making progress, each `data` handler checks active
// deadlines and pauses the stream until `setImmediate` so flooded output cannot starve `exit`
// events or timers.
import type { ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import type { Readable } from 'node:stream';

/**
 * Fixed maximum time (ms) to drain piped stdout/stderr after normal child exit before destroying
 * open pipes. Sized to drain buffered pipe output through a slow downstream reader (e.g., CI log
 * capture under contention) without false truncation while still bounding leftover grandchildren.
 */
export const POST_EXIT_DRAIN_TIMEOUT_MS = 5_000;

/** Pause (ms) between retries when `fs.writeSync` hits `EAGAIN`/`EWOULDBLOCK`. */
const EAGAIN_RETRY_MS = 1;

/** Sink receiving forwarded stdout or stderr chunks from an attached watchdog. */
export interface OutputSink {
  write(chunk: Uint8Array | string): unknown;
}

/** Injectable low-level write/sleep primitives for testing `writeAllSync`. */
export interface WriteAllSyncDeps {
  writeSync?: (fd: number, buffer: Uint8Array, offset: number, length: number) => number;
  sleepSync?: (ms: number) => void;
}

const defaultWriteSync = (fd: number, buf: Uint8Array, offset: number, length: number): number =>
  fs.writeSync(fd, buf, offset, length);

/**
 * Writes the entire `chunk` synchronously to `fd` (`1` for stdout, `2` for stderr), handling
 * partial writes, `EINTR`, and `EAGAIN`/`EWOULDBLOCK` retries so slow downstream readers neither
 * truncate output nor drop the end of a pass before exit. Blocks the event loop if the downstream
 * reader stops draining altogether.
 */
export const writeAllSync = (
  fd: number,
  chunk: Uint8Array | string,
  { writeSync = defaultWriteSync, sleepSync = (ms: number) => Bun.sleepSync(ms) }: WriteAllSyncDeps = {},
): void => {
  const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
  let offset = 0;
  while (offset < buf.byteLength) {
    try {
      const written = writeSync(fd, buf, offset, buf.byteLength - offset);
      if (written <= 0) {
        throw new Error(`short zero-byte write on fd ${fd}`);
      }
      offset += written;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'EINTR') continue;
      if (code === 'EAGAIN' || code === 'EWOULDBLOCK') {
        sleepSync(EAGAIN_RETRY_MS);
        continue;
      }
      throw err;
    }
  }
};

/** Creates an `OutputSink` that forwards chunks synchronously to file descriptor `fd`. */
export const createFdSink = (fd: number, deps?: WriteAllSyncDeps): OutputSink => ({
  write: (chunk) => writeAllSync(fd, chunk, deps),
});

/** Configuration for `attachIdleWatchdog`. */
export interface IdleWatchdogOptions {
  /** Silence duration (ms) across both stdout and stderr before `idle` resolves. */
  idleTimeoutMs: number;
  /** Optional wall-clock upper bound (ms) before `idle` resolves with `'stalled'`. */
  maxDurationMs?: number;
  /** Destination for forwarded stdout chunks (defaults to synchronous writes on fd 1). */
  stdout?: OutputSink;
  /** Destination for forwarded stderr chunks (defaults to synchronous writes on fd 2). */
  stderr?: OutputSink;
  /** Callback invoked on stream read/write failures and post-exit drain timeout truncation. */
  error: (line: string) => void;
  /** Fixed maximum post-exit drain window (ms), not extended by incoming chunks (defaults to `POST_EXIT_DRAIN_TIMEOUT_MS`). */
  drainTimeoutMs?: number;
  /** Clock returning epoch milliseconds (defaults to `Date.now`). */
  now?: () => number;
}

/** Handle returned by `attachIdleWatchdog` for monitoring silence and tearing down piped stdio. */
export interface IdleWatchdog {
  /** Resolves with `'idle'` on silence or `'stalled'` if `maxDurationMs` elapses during output. */
  readonly idle: Promise<'idle' | 'stalled'>;
  /** Stops the idle timer once the pass has settled. */
  stop(): void;
  /**
   * Drains piped stdout/stderr until EOF or a single fixed `drainTimeoutMs` deadline (whichever
   * comes first), then clears timers and destroys any remaining open streams so noisy leftover
   * grandchildren cannot delay pass completion unboundedly.
   */
  drain(): Promise<void>;
  /** Clears all timers and destroys both pipe streams. */
  destroy(): void;
}

/**
 * Attaches a silence watchdog and live output forwarder to a child's piped `stdout` and `stderr`,
 * resetting the idle timer per chunk and reporting stream, sink, or drain-timeout errors through `error`.
 */
export const attachIdleWatchdog = (
  child: Pick<ChildProcess, 'stdout' | 'stderr'>,
  {
    idleTimeoutMs,
    maxDurationMs,
    stdout = createFdSink(1),
    stderr = createFdSink(2),
    error,
    drainTimeoutMs = POST_EXIT_DRAIN_TIMEOUT_MS,
    now = Date.now,
  }: IdleWatchdogOptions,
): IdleWatchdog => {
  let stopped = false;
  let destroying = false;
  let maxExpired = false;
  let drainTimedOut = false;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let drainTimer: ReturnType<typeof setTimeout> | undefined;
  let idleResolve: ((value: 'idle' | 'stalled') => void) | undefined;
  let drainResolve: (() => void) | undefined;
  let allEndedResolve: (() => void) | undefined;
  let drainDeadline: number | undefined;
  let remaining = 0;
  const maxDeadline = maxDurationMs === undefined ? undefined : now() + maxDurationMs;

  const allEnded = new Promise<void>((resolve) => {
    allEndedResolve = resolve;
  });

  const armIdle = (): void => {
    clearTimeout(idleTimer);
    if (!stopped && idleResolve !== undefined) {
      idleTimer = setTimeout(() => idleResolve?.('idle'), idleTimeoutMs);
    }
  };

  const idle = new Promise<'idle' | 'stalled'>((resolve) => {
    idleResolve = resolve;
    armIdle();
  });

  const stop = (): void => {
    stopped = true;
    clearTimeout(idleTimer);
    idleTimer = undefined;
  };

  const destroy = (): void => {
    stop();
    destroying = true;
    clearTimeout(drainTimer);
    drainTimer = undefined;
    child.stdout?.destroy();
    child.stderr?.destroy();
  };

  const expireMaxDuration = (): void => {
    if (stopped || maxExpired) return;
    maxExpired = true;
    stop();
    // Pause both streams so buffered pipe data cannot keep starving the event loop before the
    // caller kills the process tree, without closing the pipe early and racing SIGPIPE against ps.
    child.stdout?.pause();
    child.stderr?.pause();
    idleResolve?.('stalled');
  };

  const expireDrain = (): void => {
    if (drainTimedOut || remaining === 0) return;
    drainTimedOut = true;
    error(`[test-ci] post-exit drain timed out after ${drainTimeoutMs} ms, closing open streams (output may be truncated)`);
    destroy();
    drainResolve?.();
  };

  const checkMaxDeadline = (): boolean => {
    if (drainDeadline === undefined && !stopped && maxDeadline !== undefined && now() >= maxDeadline) {
      expireMaxDuration();
      return true;
    }
    return false;
  };

  const wireStream = (stream: Readable | null, sink: OutputSink, label: 'stdout' | 'stderr'): void => {
    if (!stream) return;
    remaining += 1;
    let done = false;
    let writeFailed = false;
    const markDone = (): void => {
      if (done) return;
      done = true;
      remaining -= 1;
      if (remaining === 0) allEndedResolve?.();
    };
    stream.on('error', (err: unknown) => {
      if (!destroying) {
        error(`[test-ci] ${label} stream error: ${err instanceof Error ? err.message : String(err)}`);
      }
      markDone();
    });
    stream.on('end', markDone);
    stream.on('close', markDone);
    stream.on('data', (chunk: Buffer | string) => {
      if (destroying || maxExpired) return;
      if (drainDeadline !== undefined && now() >= drainDeadline) {
        expireDrain();
        return;
      }
      if (checkMaxDeadline()) return;
      // Clear the idle timer before writing so a slow synchronous write cannot trigger a spurious timeout.
      clearTimeout(idleTimer);
      if (!writeFailed) {
        try {
          sink.write(chunk);
        } catch (err) {
          writeFailed = true;
          error(`[test-ci] ${label} write error: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      armIdle();
      // Yield to the event loop between chunks so continuous output cannot starve `exit` or timers.
      stream.pause();
      setImmediate(() => {
        if (!destroying && !maxExpired && !done && !stream.destroyed) stream.resume();
      });
    });
  };

  wireStream(child.stdout, stdout, 'stdout');
  wireStream(child.stderr, stderr, 'stderr');
  if (remaining === 0) allEndedResolve?.();

  const drain = async (): Promise<void> => {
    stop();
    if (destroying || remaining === 0) {
      destroy();
      return;
    }
    drainDeadline = now() + drainTimeoutMs;
    try {
      await Promise.race([
        allEnded,
        new Promise<void>((resolve) => {
          drainResolve = resolve;
          drainTimer = setTimeout(expireDrain, drainTimeoutMs);
        }),
      ]);
    } finally {
      drainDeadline = undefined;
      drainResolve = undefined;
      clearTimeout(drainTimer);
      drainTimer = undefined;
      destroy();
    }
  };

  return { idle, stop, drain, destroy };
};
