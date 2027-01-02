import { spawn, type ChildProcess, type SpawnSyncReturns } from 'child_process';

/**
 * Output ceiling for every forge CLI spawn (`gh`, `gt`, `glab`). Node's `spawnSync` default is
 * 1 MiB, which one page of 100 pull requests with full bodies already exceeds.
 */
export const FORGE_CLI_MAX_BUFFER = 256 * 1024 * 1024;

/**
 * Default wall-clock ceiling for one forge CLI spawn (`gh`, `gt`, `glab`) when the caller passes no
 * `timeoutMs`. A stalled socket must not wedge an unattended campaign turn forever. Pass an explicit
 * `timeoutMs` to raise it, or `0` to opt out for a call that is legitimately unbounded.
 */
export const DEFAULT_FORGE_CLI_TIMEOUT_MS = 60_000;

/** Grace between the `SIGTERM` a timed-out async spawn gets and the `SIGKILL` that follows if it is still alive. */
export const FORGE_CLI_KILL_GRACE_MS = 5_000;

/** `timeoutMs` a spawn actually uses: the caller's value, else `DEFAULT_FORGE_CLI_TIMEOUT_MS`. */
export const resolveForgeTimeoutMs = (timeoutMs?: number): number => timeoutMs ?? DEFAULT_FORGE_CLI_TIMEOUT_MS;

export type ForgeSpawnResult = {
  status: number | null;
  stdout: string;
  stderr: string;
  error: NodeJS.ErrnoException | null;
};

export type ConcurrencyGate = {
  getLimit(): number;
  setLimit(limit: number): void;
  acquire(): Promise<void>;
  release(): void;
};

/** Bounded in-process concurrency semaphore for async forge CLI spawns. */
export function createConcurrencyGate(tool: string, defaultLimit: number): ConcurrencyGate {
  let limit = defaultLimit;
  let active = 0;
  const waitQueue: Array<() => void> = [];

  const drain = (): void => {
    while (active < limit && waitQueue.length > 0) {
      const next = waitQueue.shift();
      next?.();
    }
  };

  return {
    getLimit: () => limit,
    setLimit: (next: number) => {
      if (!Number.isInteger(next) || next < 1) {
        throw new RangeError(`${tool} concurrency limit must be a positive integer, got ${next}`);
      }
      limit = next;
      drain();
    },
    acquire: () => {
      if (active < limit) {
        active++;
        return Promise.resolve();
      }
      return new Promise<void>((resolve) => {
        waitQueue.push(() => {
          active++;
          resolve();
        });
      });
    },
    release: () => {
      active = Math.max(0, active - 1);
      drain();
    },
  };
}

/** Keeps what `stream` sends while `accepts()`, up to `maxBuffer` bytes; the chunk that goes past them is dropped and calls `onOverflow`. Returns a reader of the text so far. */
function collectBounded(stream: NodeJS.ReadableStream | null, maxBuffer: number, accepts: () => boolean, onOverflow: () => void): () => string {
  const chunks: Buffer[] = [];
  let bytes = 0;
  stream?.on('data', (chunk: Buffer | string) => {
    if (!accepts()) return;
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf-8');
    bytes += buf.length;
    if (bytes > maxBuffer) onOverflow();
    else chunks.push(buf);
  });
  return () => Buffer.concat(chunks).toString('utf-8');
}

/** After `timeoutMs` (0: never) sends `SIGTERM` and calls `onTimeout`; a child still alive `graceMs` later gets `SIGKILL`. */
function armKillTimeout(child: ChildProcess, timeoutMs: number, graceMs: number, onTimeout: () => void): NodeJS.Timeout | undefined {
  if (timeoutMs <= 0) return undefined;
  return setTimeout(() => {
    // A hung child may ignore SIGTERM; escalate unless it has exited meanwhile. unref'd so it never holds the event loop open.
    const escalation = setTimeout(() => void child.kill('SIGKILL'), graceMs).unref();
    for (const end of ['error', 'close']) child.once(end, () => clearTimeout(escalation));
    child.kill('SIGTERM');
    onTimeout();
  }, timeoutMs);
}

export type SpawnForgeAsyncOptions = {
  input?: string;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
  maxBuffer?: number;
  /** Test seam: grace between `SIGTERM` and `SIGKILL` for a timed-out child; defaults to `FORGE_CLI_KILL_GRACE_MS`. */
  killGraceMs?: number;
};

/** Non-blocking forge CLI spawn with bounded stdout/stderr collection and SIGTERM -> SIGKILL timeout enforcement. */
export async function spawnForgeAsync(
  tool: string,
  args: string[],
  gate: ConcurrencyGate,
  options?: SpawnForgeAsyncOptions,
): Promise<ForgeSpawnResult> {
  const maxBuffer = options?.maxBuffer ?? FORGE_CLI_MAX_BUFFER;
  const spawnOptions = {
    stdio: ['pipe', 'pipe', 'pipe'] as ['pipe', 'pipe', 'pipe'],
    ...(options?.env === undefined ? {} : { env: options.env }),
  };

  await gate.acquire();
  let timer: NodeJS.Timeout | undefined;
  try {
    const child = spawn(tool, args, spawnOptions);
    return await new Promise<ForgeSpawnResult>((resolve, reject) => {
      let settled = false;
      const accepts = (): boolean => !settled;
      const onOverflow = (): void => {
        settled = true;
        child.kill('SIGTERM');
        reject(forgeOutputOverflow(tool, args, maxBuffer));
      };
      const stdout = collectBounded(child.stdout, maxBuffer, accepts, onOverflow);
      const stderr = collectBounded(child.stderr, maxBuffer, accepts, onOverflow);
      const finish = (status: number | null, error: NodeJS.ErrnoException | null): void => {
        if (settled) return;
        settled = true;
        resolve({ status, stdout: stdout(), stderr: stderr(), error });
      };
      timer = armKillTimeout(child, resolveForgeTimeoutMs(options?.timeoutMs), options?.killGraceMs ?? FORGE_CLI_KILL_GRACE_MS, () =>
        finish(null, Object.assign(new Error(`spawn ${tool} ETIMEDOUT`), { code: 'ETIMEDOUT' })),
      );
      child.on('error', (err) => finish(null, err));
      child.on('close', (code) => finish(code, null));

      child.stdin?.on('error', () => {});
      if (options?.input !== undefined) child.stdin?.write(options.input);
      child.stdin?.end();
    });
  } finally {
    clearTimeout(timer);
    gate.release();
  }
}

/** The error of a forge CLI spawn whose output went past its buffer of `maxBuffer` bytes. */
export const forgeOutputOverflow = (tool: string, args: string[], maxBuffer: number): Error =>
  new Error(`${tool} ${args.join(' ')}: output exceeded the ${maxBuffer}-byte spawn buffer (ENOBUFS) and was cut off`);

/**
 * Normalizes a forge CLI `spawnSync` result. Output past the buffer is cut off mid-stream, so an
 * `ENOBUFS` result is thrown here, before any caller can parse or print the partial stdout.
 */
export function toForgeSpawnResult(tool: string, args: string[], raw: SpawnSyncReturns<string>): ForgeSpawnResult {
  const error = (raw.error as NodeJS.ErrnoException | undefined) ?? null;
  if (error?.code === 'ENOBUFS') {
    throw forgeOutputOverflow(tool, args, FORGE_CLI_MAX_BUFFER);
  }
  return { status: raw.status, stdout: raw.stdout ?? '', stderr: raw.stderr ?? '', error };
}

/**
 * The error a failed forge CLI spawn raises, so a timeout or a missing binary never reads as an
 * opaque `fallback`. A timeout (`ETIMEDOUT`, `status: null`, empty output) names the limit
 * (`timeoutMs`, else the default); otherwise stderr, then stdout, then `result.error.message`
 * (`fallback: message`), then `fallback` alone.
 */
export function forgeSpawnFailure(result: ForgeSpawnResult, fallback: string, timeoutMs?: number): Error {
  if (result.error?.code === 'ETIMEDOUT') {
    return new Error(`${fallback.replace(/ failed$/, '')} timed out after ${resolveForgeTimeoutMs(timeoutMs)}ms`);
  }
  const detail = result.stderr.trim() || result.stdout.trim();
  if (detail) return new Error(detail);
  return new Error(result.error?.message ? `${fallback}: ${result.error.message}` : fallback);
}

/**
 * Parses a forge CLI's JSON reply, mapping a blank body to `null` and naming `context` (the command
 * or endpoint) when the body is not JSON, instead of a bare `SyntaxError`.
 */
export function parseForgeJson<T>(text: string, context: string): T | null {
  if (!text.trim()) return null;
  try {
    return JSON.parse(text) as T;
  } catch (error) {
    throw new Error(`${context}: malformed JSON response (${error instanceof Error ? error.message : String(error)})`);
  }
}
