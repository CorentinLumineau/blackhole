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

/**
 * Normalizes a forge CLI `spawnSync` result. Output past the buffer is cut off mid-stream, so an
 * `ENOBUFS` result is thrown here, before any caller can parse or print the partial stdout.
 */
export function toForgeSpawnResult(tool: string, args: string[], raw: SpawnSyncReturns<string>): ForgeSpawnResult {
  const error = (raw.error as NodeJS.ErrnoException | undefined) ?? null;
  if (error?.code === 'ENOBUFS') {
    throw new Error(
      `${tool} ${args.join(' ')}: output exceeded the ${FORGE_CLI_MAX_BUFFER}-byte spawn buffer (ENOBUFS) and was cut off`,
    );
  }
  return { status: raw.status, stdout: raw.stdout ?? '', stderr: raw.stderr ?? '', error };
}
