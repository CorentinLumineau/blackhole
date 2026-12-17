import { spawn, spawnSync } from 'child_process';
import {
  FORGE_CLI_KILL_GRACE_MS,
  FORGE_CLI_MAX_BUFFER,
  resolveForgeTimeoutMs,
  toForgeSpawnResult,
  type ForgeSpawnResult,
} from './spawn.ts';

export type GhSpawnResult = ForgeSpawnResult;

export const DEFAULT_GH_CONCURRENCY = 6;

let ghConcurrencyLimit = DEFAULT_GH_CONCURRENCY;
let activeGhSpawns = 0;
const ghWaitQueue: Array<() => void> = [];

export function getGhConcurrencyLimit(): number {
  return ghConcurrencyLimit;
}

export function setGhConcurrencyLimit(limit: number): void {
  if (!Number.isInteger(limit) || limit < 1) {
    throw new RangeError(`gh concurrency limit must be a positive integer, got ${limit}`);
  }
  ghConcurrencyLimit = limit;
  drainGhWaitQueue();
}

function drainGhWaitQueue(): void {
  while (activeGhSpawns < ghConcurrencyLimit && ghWaitQueue.length > 0) {
    const next = ghWaitQueue.shift();
    next?.();
  }
}

function acquireGhSlot(): Promise<void> {
  if (activeGhSpawns < ghConcurrencyLimit) {
    activeGhSpawns++;
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    ghWaitQueue.push(() => {
      activeGhSpawns++;
      resolve();
    });
  });
}

function releaseGhSlot(): void {
  activeGhSpawns = Math.max(0, activeGhSpawns - 1);
  drainGhWaitQueue();
}

/** `args` with `--repo <repo>` appended unless the caller already pinned one. */
const withRepoFlag = (args: string[], repo?: string): string[] => (repo && !args.includes('--repo') ? [...args, '--repo', repo] : [...args]);

/** Blocking `gh` spawn, for synchronous call chains; `runGhAsync` is its non-blocking twin. With it, the only `gh` spawn sites (ADR-027, V-FORGE-01). */
export function runGh(
  args: string[],
  options?: { repo?: string; input?: string; timeoutMs?: number; env?: Record<string, string>; cwd?: string },
): GhSpawnResult {
  const fullArgs = withRepoFlag(args, options?.repo);
  const spawnOptions = {
    encoding: 'utf-8' as const,
    maxBuffer: FORGE_CLI_MAX_BUFFER,
    ...(options?.cwd === undefined ? {} : { cwd: options.cwd }),
    ...(options?.input === undefined ? {} : { input: options.input }),
    timeout: resolveForgeTimeoutMs(options?.timeoutMs),
    // A credential for one call goes in the child's environment, never in argv (visible in `ps`).
    env: options?.env === undefined ? process.env : { ...process.env, ...options.env },
  };
  const result = spawnSync('gh', fullArgs, spawnOptions);
  return toForgeSpawnResult('gh', fullArgs, result);
}

export type GhApiMethod = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

/** The error a non-zero `gh` exit raises: stderr first, then stdout, then `fallback`. */
const ghFailure = (result: GhSpawnResult, fallback: string): Error =>
  new Error(result.stderr.trim() || result.stdout.trim() || result.error?.message || fallback);

/** Newer `gh` refuses a response holding terminal escape sequences unless this flag is passed; an older `gh` rejects it as unknown. */
const ESCAPE_SEQUENCES_FLAG = '--allow-escape-sequences';
const rejectsEscapeFlag = (result: GhSpawnResult): boolean => /unknown flag/i.test(result.stderr) && result.stderr.includes(ESCAPE_SEQUENCES_FLAG);

/** Body of a REST call's result: parsed JSON, `null` for an empty body; a timeout or non-zero exit throws. */
const restJsonBody = <T>(result: GhSpawnResult, method: GhApiMethod, endpoint: string, timeoutMs?: number): T => {
  if (result.error?.code === 'ETIMEDOUT') throw new Error(`gh api ${method} ${endpoint} timed out after ${resolveForgeTimeoutMs(timeoutMs)}ms`);
  if (result.status !== 0) throw ghFailure(result, `gh api ${method} ${endpoint} failed`);
  return (result.stdout.trim() ? JSON.parse(result.stdout) : null) as T;
};

/**
 * One GitHub REST call through `gh api` (ADR-048). REST works with a plain token wherever GraphQL
 * is blocked or `gh auth status` fails, so every GitHub adapter call goes through here. A JSON
 * `body` is sent on stdin. Returns the raw spawn result so callers can tell a 404 from a failure.
 */
export function runGhApi(
  method: GhApiMethod,
  endpoint: string,
  body?: unknown,
  options?: { timeoutMs?: number; env?: Record<string, string>; cwd?: string },
): GhSpawnResult {
  const args = ['api', '-X', method, endpoint];
  if (body === undefined) return runGh(args, options);
  return runGh([...args, '--input', '-'], { ...options, input: JSON.stringify(body) });
}

export const isNotFound = (result: GhSpawnResult): boolean => /HTTP 404/.test(result.stderr);

export function runGhApiRestJson<T>(method: GhApiMethod, endpoint: string, body?: unknown, options?: { timeoutMs?: number }): T {
  return restJsonBody<T>(runGhApi(method, endpoint, body, options), method, endpoint, options?.timeoutMs);
}

export type RunGhAsyncOptions = {
  repo?: string;
  input?: string;
  timeoutMs?: number;
  env?: Record<string, string>;
  maxBuffer?: number;
  /** Test seam: grace between `SIGTERM` and `SIGKILL` for a timed-out child; defaults to `FORGE_CLI_KILL_GRACE_MS`. */
  killGraceMs?: number;
};

/**
 * Non-blocking counterpart to `runGh` using `child_process.spawn` under the in-process
 * concurrency semaphore so `Promise.all` bursts overlap on the event loop without exceeding
 * `ghConcurrencyLimit` active subprocesses.
 */
export async function runGhAsync(args: string[], options?: RunGhAsyncOptions): Promise<GhSpawnResult> {
  const fullArgs = withRepoFlag(args, options?.repo);
  const maxBuffer = options?.maxBuffer ?? FORGE_CLI_MAX_BUFFER;
  const spawnOptions = {
    stdio: ['pipe', 'pipe', 'pipe'] as ['pipe', 'pipe', 'pipe'],
    // A credential for one call goes in the child's environment, never in argv (visible in `ps`).
    ...(options?.env === undefined ? {} : { env: { ...process.env, ...options.env } }),
  };

  await acquireGhSlot();

  return new Promise<GhSpawnResult>((resolve, reject) => {
    let settled = false;
    let exited = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;

    const finishResolve = (result: GhSpawnResult): void => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      releaseGhSlot();
      resolve(result);
    };

    const finishReject = (err: Error): void => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      releaseGhSlot();
      reject(err);
    };

    let child: ReturnType<typeof spawn>;
    try {
      child = spawn('gh', fullArgs, spawnOptions);
    } catch (err) {
      finishReject(err instanceof Error ? err : new Error(String(err)));
      return;
    }

    const onBufferOverflow = (): void => {
      if (settled) return;
      child.kill('SIGTERM');
      finishReject(
        new Error(
          `gh ${fullArgs.join(' ')}: output exceeded the ${maxBuffer}-byte spawn buffer (ENOBUFS) and was cut off`,
        ),
      );
    };

    child.stdout?.on('data', (chunk: Buffer | string) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf-8');
      stdoutBytes += buf.length;
      if (stdoutBytes > maxBuffer) {
        onBufferOverflow();
        return;
      }
      stdoutChunks.push(buf);
    });

    child.stderr?.on('data', (chunk: Buffer | string) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf-8');
      stderrBytes += buf.length;
      if (stderrBytes > maxBuffer) {
        onBufferOverflow();
        return;
      }
      stderrChunks.push(buf);
    });

    const timeoutMs = resolveForgeTimeoutMs(options?.timeoutMs);
    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        if (settled) return;
        child.kill('SIGTERM');
        // A hung child may ignore SIGTERM; escalate unless it has exited meanwhile. unref'd so it never holds the event loop open.
        setTimeout(() => {
          if (!exited) child.kill('SIGKILL');
        }, options?.killGraceMs ?? FORGE_CLI_KILL_GRACE_MS).unref();
        const timeoutErr = Object.assign(new Error('spawn gh ETIMEDOUT'), { code: 'ETIMEDOUT' }) as NodeJS.ErrnoException;
        finishResolve({
          status: null,
          stdout: Buffer.concat(stdoutChunks).toString('utf-8'),
          stderr: Buffer.concat(stderrChunks).toString('utf-8'),
          error: timeoutErr,
        });
      }, timeoutMs);
    }

    child.on('error', (err) => {
      exited = true;
      finishResolve({
        status: null,
        stdout: Buffer.concat(stdoutChunks).toString('utf-8'),
        stderr: Buffer.concat(stderrChunks).toString('utf-8'),
        error: err as NodeJS.ErrnoException,
      });
    });

    child.on('close', (code) => {
      exited = true;
      finishResolve({
        status: code,
        stdout: Buffer.concat(stdoutChunks).toString('utf-8'),
        stderr: Buffer.concat(stderrChunks).toString('utf-8'),
        error: null,
      });
    });

    if (child.stdin) {
      child.stdin.on('error', () => {});
      if (options?.input !== undefined) {
        child.stdin.write(options.input);
      }
      child.stdin.end();
    }
  });
}

export async function runGhJsonAsync<T>(args: string[], options?: { repo?: string; timeoutMs?: number }): Promise<T> {
  return JSON.parse(await runGhTextAsync(args, options)) as T;
}

export async function runGhTextAsync(args: string[], options?: { repo?: string; timeoutMs?: number }): Promise<string> {
  const result = await runGhAsync(args, options);
  if (result.status !== 0) throw ghFailure(result, `gh ${args.join(' ')} failed`);
  return result.stdout;
}

export async function runGhApiJsonAsync<T>(endpoint: string, options?: { repo?: string; timeoutMs?: number }): Promise<T> {
  return runGhJsonAsync<T>(['api', endpoint], options);
}

/** Raw text from `gh api`, retrying once without `ESCAPE_SEQUENCES_FLAG` when an older `gh` rejects it (Actions job logs carry ANSI). */
export async function runGhApiTextAsync(endpoint: string, options?: { repo?: string; timeoutMs?: number }): Promise<string> {
  const result = await runGhAsync(['api', ESCAPE_SEQUENCES_FLAG, endpoint], options);
  if (result.status === 0) return result.stdout;
  if (rejectsEscapeFlag(result)) return runGhTextAsync(['api', endpoint], options);
  throw ghFailure(result, `gh api ${endpoint} failed`);
}

/** Async counterpart to `runGhApi`. */
export async function runGhApiAsync(
  method: GhApiMethod,
  endpoint: string,
  body?: unknown,
  options?: { timeoutMs?: number; env?: Record<string, string> },
): Promise<GhSpawnResult> {
  const args = ['api', '-X', method, endpoint];
  if (body === undefined) return runGhAsync(args, options);
  return runGhAsync([...args, '--input', '-'], { ...options, input: JSON.stringify(body) });
}

export async function runGhApiRestJsonAsync<T>(
  method: GhApiMethod,
  endpoint: string,
  body?: unknown,
  options?: { timeoutMs?: number },
): Promise<T> {
  return restJsonBody<T>(await runGhApiAsync(method, endpoint, body, options), method, endpoint, options?.timeoutMs);
}
