import { spawnSync } from 'child_process';
import { FORGE_CLI_MAX_BUFFER, toForgeSpawnResult, type ForgeSpawnResult } from './spawn.ts';

export type GhSpawnResult = ForgeSpawnResult;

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
