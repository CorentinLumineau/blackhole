import { spawn, spawnSync } from 'child_process';
import { FORGE_CLI_MAX_BUFFER, toForgeSpawnResult, type ForgeSpawnResult } from './spawn.ts';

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

/** Sole `gh` spawn site for the GitHub forge backend (ADR-027, #679). */
export function runGh(
  args: string[],
  options?: { repo?: string; input?: string; timeoutMs?: number; env?: Record<string, string> },
): GhSpawnResult {
  const fullArgs = [...args];
  if (options?.repo && !args.includes('--repo')) {
    fullArgs.push('--repo', options.repo);
  }
  const spawnOptions = {
    encoding: 'utf-8' as const,
    maxBuffer: FORGE_CLI_MAX_BUFFER,
    ...(options?.input === undefined ? {} : { input: options.input }),
    ...(options?.timeoutMs === undefined ? {} : { timeout: options.timeoutMs }),
    // A credential for one call goes in the child's environment, never in argv (visible in `ps`).
    ...(options?.env === undefined ? {} : { env: { ...process.env, ...options.env } }),
  };
  const result = spawnSync('gh', fullArgs, spawnOptions);
  return toForgeSpawnResult('gh', fullArgs, result);
}

export function runGhJson<T>(args: string[], options?: { repo?: string }): T {
  const result = runGh(args, options);
  if (result.status !== 0) {
    throw new Error(result.stderr.trim() || result.stdout.trim() || `gh ${args.join(' ')} failed`);
  }
  return JSON.parse(result.stdout) as T;
}

export function runGhText(args: string[], options?: { repo?: string }): string {
  const result = runGh(args, options);
  if (result.status !== 0) {
    throw new Error(result.stderr.trim() || result.stdout.trim() || `gh ${args.join(' ')} failed`);
  }
  return result.stdout;
}

export function runGhApiJson<T>(endpoint: string, options?: { repo?: string }): T {
  return runGhJson<T>(['api', endpoint], options);
}

/**
 * Raw text from `gh api`. Newer `gh` refuses a response holding terminal escape sequences (Actions
 * job logs carry ANSI) unless `--allow-escape-sequences` is passed; an older `gh` rejects that
 * flag as unknown, so a refusal naming it retries once without.
 */
export function runGhApiText(endpoint: string, options?: { repo?: string }): string {
  const flag = '--allow-escape-sequences';
  const result = runGh(['api', flag, endpoint], options);
  if (result.status === 0) return result.stdout;
  if (/unknown flag/i.test(result.stderr) && result.stderr.includes(flag)) {
    return runGhText(['api', endpoint], options);
  }
  throw new Error(result.stderr.trim() || result.stdout.trim() || `gh api ${endpoint} failed`);
}

export type GhApiMethod = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

/**
 * One GitHub REST call through `gh api` (ADR-048). REST works with a plain token wherever GraphQL
 * is blocked or `gh auth status` fails, so every GitHub adapter call goes through here. A JSON
 * `body` is sent on stdin. Returns the raw spawn result so callers can tell a 404 from a failure.
 */
export function runGhApi(
  method: GhApiMethod,
  endpoint: string,
  body?: unknown,
  options?: { timeoutMs?: number; env?: Record<string, string> },
): GhSpawnResult {
  const args = ['api', '-X', method, endpoint];
  if (body === undefined) return runGh(args, options);
  return runGh([...args, '--input', '-'], { ...options, input: JSON.stringify(body) });
}

export const isNotFound = (result: GhSpawnResult): boolean => /HTTP 404/.test(result.stderr);

export function runGhApiRestJson<T>(method: GhApiMethod, endpoint: string, body?: unknown, options?: { timeoutMs?: number }): T {
  const result = runGhApi(method, endpoint, body, options);
  if (result.error?.code === 'ETIMEDOUT') throw new Error(`gh api ${method} ${endpoint} timed out after ${options?.timeoutMs}ms`);
  if (result.status !== 0) {
    throw new Error(result.stderr.trim() || result.stdout.trim() || `gh api ${method} ${endpoint} failed`);
  }
  return (result.stdout.trim() ? JSON.parse(result.stdout) : null) as T;
}

export type RunGhAsyncOptions = {
  repo?: string;
  input?: string;
  timeoutMs?: number;
  env?: Record<string, string>;
  maxBuffer?: number;
};

/**
 * Non-blocking counterpart to `runGh` using `child_process.spawn` under the in-process
 * concurrency semaphore so `Promise.all` bursts overlap on the event loop without exceeding
 * `ghConcurrencyLimit` active subprocesses.
 */
export async function runGhAsync(args: string[], options?: RunGhAsyncOptions): Promise<GhSpawnResult> {
  const fullArgs = [...args];
  if (options?.repo && !args.includes('--repo')) {
    fullArgs.push('--repo', options.repo);
  }
  const maxBuffer = options?.maxBuffer ?? FORGE_CLI_MAX_BUFFER;
  const spawnOptions = {
    stdio: ['pipe', 'pipe', 'pipe'] as ['pipe', 'pipe', 'pipe'],
    // A credential for one call goes in the child's environment, never in argv (visible in `ps`).
    ...(options?.env === undefined ? {} : { env: { ...process.env, ...options.env } }),
  };

  await acquireGhSlot();

  return new Promise<GhSpawnResult>((resolve, reject) => {
    let settled = false;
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

    if (options?.timeoutMs !== undefined && options.timeoutMs > 0) {
      timer = setTimeout(() => {
        if (settled) return;
        child.kill('SIGTERM');
        const timeoutErr = Object.assign(new Error('spawn gh ETIMEDOUT'), { code: 'ETIMEDOUT' }) as NodeJS.ErrnoException;
        finishResolve({
          status: null,
          stdout: Buffer.concat(stdoutChunks).toString('utf-8'),
          stderr: Buffer.concat(stderrChunks).toString('utf-8'),
          error: timeoutErr,
        });
      }, options.timeoutMs);
    }

    child.on('error', (err) => {
      finishResolve({
        status: null,
        stdout: Buffer.concat(stdoutChunks).toString('utf-8'),
        stderr: Buffer.concat(stderrChunks).toString('utf-8'),
        error: err as NodeJS.ErrnoException,
      });
    });

    child.on('close', (code) => {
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

export async function runGhJsonAsync<T>(args: string[], options?: { repo?: string }): Promise<T> {
  const result = await runGhAsync(args, options);
  if (result.status !== 0) {
    throw new Error(result.stderr.trim() || result.stdout.trim() || `gh ${args.join(' ')} failed`);
  }
  return JSON.parse(result.stdout) as T;
}

export async function runGhTextAsync(args: string[], options?: { repo?: string }): Promise<string> {
  const result = await runGhAsync(args, options);
  if (result.status !== 0) {
    throw new Error(result.stderr.trim() || result.stdout.trim() || `gh ${args.join(' ')} failed`);
  }
  return result.stdout;
}

export async function runGhApiJsonAsync<T>(endpoint: string, options?: { repo?: string }): Promise<T> {
  return runGhJsonAsync<T>(['api', endpoint], options);
}

/** Async counterpart to `runGhApiText`, preserving the `--allow-escape-sequences` retry fallback. */
export async function runGhApiTextAsync(endpoint: string, options?: { repo?: string }): Promise<string> {
  const flag = '--allow-escape-sequences';
  const result = await runGhAsync(['api', flag, endpoint], options);
  if (result.status === 0) return result.stdout;
  if (/unknown flag/i.test(result.stderr) && result.stderr.includes(flag)) {
    return runGhTextAsync(['api', endpoint], options);
  }
  throw new Error(result.stderr.trim() || result.stdout.trim() || `gh api ${endpoint} failed`);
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
  const result = await runGhApiAsync(method, endpoint, body, options);
  if (result.error?.code === 'ETIMEDOUT') throw new Error(`gh api ${method} ${endpoint} timed out after ${options?.timeoutMs}ms`);
  if (result.status !== 0) {
    throw new Error(result.stderr.trim() || result.stdout.trim() || `gh api ${method} ${endpoint} failed`);
  }
  return (result.stdout.trim() ? JSON.parse(result.stdout) : null) as T;
}
