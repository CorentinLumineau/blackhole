import type { SpawnSyncReturns } from 'child_process';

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
