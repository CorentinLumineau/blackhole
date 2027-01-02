// Synchronous fd-level output forwarding and silence watchdog for bounded CI passes (#4137).
// Writes directly to fds 1 and 2 via `fs.writeSync` without ever touching `process.stdout` or
// `process.stderr`: under Bun, merely accessing those getters sets `O_NONBLOCK` on the shared
// inherited descriptors, causing slow downstream readers to fail children with `EAGAIN`.
import type { ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import type { Readable } from 'node:stream';

/** How long to wait after normal child exit with no further output before abandoning open pipes. */
export const POST_EXIT_DRAIN_IDLE_MS = 250;

/** Pause (ms) between retries when `fs.writeSync` hits `EAGAIN`/`EWOULDBLOCK`. */
const EAGAIN_RETRY_MS = 1;

export interface OutputSink {
  write(chunk: Uint8Array | string): unknown;
}

export interface WriteAllSyncDeps {
  writeSync?: (fd: number, buffer: Uint8Array, offset: number, length: number) => number;
  sleepSync?: (ms: number) => void;
}

/**
 * Writes the entire `chunk` synchronously to `fd` (`1` for stdout, `2` for stderr), handling
 * partial writes, `EINTR`, and `EAGAIN`/`EWOULDBLOCK` retries so slow downstream readers neither
 * truncate output nor drop the end of a pass before exit.
 */
const defaultWriteSync = (fd: number, buf: Uint8Array, offset: number, length: number): number =>
  fs.writeSync(fd, buf, offset, length);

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

export const createFdSink = (fd: number, deps?: WriteAllSyncDeps): OutputSink => ({
  write: (chunk) => writeAllSync(fd, chunk, deps),
});

export interface IdleWatchdogOptions {
  idleTimeoutMs: number;
  stdout?: OutputSink;
  stderr?: OutputSink;
  error: (line: string) => void;
  drainIdleMs?: number;
}

export interface IdleWatchdog {
  /** Resolves with `'idle'` when neither stream produces output for `idleTimeoutMs`. */
  readonly idle: Promise<'idle'>;
  /** Stops the idle timer once the pass has settled. */
  stop(): void;
  /**
   * Drains piped stdout/stderr to EOF after normal child exit. Resets its inactivity bound on
   * every chunk so slow readers finish receiving all lines without hanging on detached children
   * that keep the inherited write ends open silently.
   */
  drain(): Promise<void>;
  /** Clears all timers and destroys both pipe streams. */
  destroy(): void;
}

export const attachIdleWatchdog = (
  child: Pick<ChildProcess, 'stdout' | 'stderr'>,
  {
    idleTimeoutMs,
    stdout = createFdSink(1),
    stderr = createFdSink(2),
    error,
    drainIdleMs = POST_EXIT_DRAIN_IDLE_MS,
  }: IdleWatchdogOptions,
): IdleWatchdog => {
  let stopped = false;
  let draining = false;
  let destroying = false;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let drainTimer: ReturnType<typeof setTimeout> | undefined;
  let idleResolve: ((value: 'idle') => void) | undefined;
  let drainResolve: (() => void) | undefined;
  let allEndedResolve: (() => void) | undefined;
  let remaining = 0;

  const allEnded = new Promise<void>((resolve) => {
    allEndedResolve = resolve;
  });

  const armIdle = (): void => {
    clearTimeout(idleTimer);
    if (!stopped && idleResolve !== undefined) {
      idleTimer = setTimeout(() => idleResolve?.('idle'), idleTimeoutMs);
    }
  };

  const armDrain = (): void => {
    clearTimeout(drainTimer);
    if (draining && remaining > 0 && drainResolve !== undefined) {
      drainTimer = setTimeout(() => drainResolve?.(), drainIdleMs);
    }
  };

  const idle = new Promise<'idle'>((resolve) => {
    idleResolve = resolve;
    armIdle();
  });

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
      // Clear timers before writing so a slow synchronous write cannot trigger a spurious timeout.
      clearTimeout(idleTimer);
      clearTimeout(drainTimer);
      if (!writeFailed) {
        try {
          sink.write(chunk);
        } catch (err) {
          writeFailed = true;
          error(`[test-ci] ${label} write error: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      armIdle();
      armDrain();
    });
  };

  wireStream(child.stdout, stdout, 'stdout');
  wireStream(child.stderr, stderr, 'stderr');
  if (remaining === 0) allEndedResolve?.();

  const stop = (): void => {
    stopped = true;
    clearTimeout(idleTimer);
    idleTimer = undefined;
  };

  const destroy = (): void => {
    stop();
    draining = false;
    destroying = true;
    clearTimeout(drainTimer);
    drainTimer = undefined;
    child.stdout?.destroy();
    child.stderr?.destroy();
  };

  const drain = async (): Promise<void> => {
    stop();
    if (remaining === 0) {
      destroy();
      return;
    }
    draining = true;
    try {
      await Promise.race([
        allEnded,
        new Promise<void>((resolve) => {
          drainResolve = resolve;
          armDrain();
        }),
      ]);
    } finally {
      draining = false;
      clearTimeout(drainTimer);
      drainTimer = undefined;
      destroy();
    }
  };

  return { idle, stop, drain, destroy };
};
