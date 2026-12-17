import { spawnSync } from 'child_process';
import { FORGE_CLI_MAX_BUFFER, resolveForgeTimeoutMs, toForgeSpawnResult, type ForgeSpawnResult } from './spawn.ts';

export type GlabSpawnResult = ForgeSpawnResult;

/** Sole `glab` spawn site for the GitLab forge backend (ADR-027, #681). */
export function runGlab(args: string[], options?: { timeoutMs?: number }): GlabSpawnResult {
  const result = spawnSync('glab', args, {
    encoding: 'utf-8',
    maxBuffer: FORGE_CLI_MAX_BUFFER,
    timeout: resolveForgeTimeoutMs(options?.timeoutMs),
    env: process.env,
  });
  return toForgeSpawnResult('glab', args, result);
}

export function runGlabJson<T>(args: string[]): T {
  const jsonArgs = args.includes('--output') ? args : [...args, '--output', 'json'];
  const result = runGlab(jsonArgs);
  if (result.status !== 0) {
    throw new Error(result.stderr.trim() || result.stdout.trim() || `glab ${args.join(' ')} failed`);
  }
  return JSON.parse(result.stdout) as T;
}

export function runGlabText(args: string[]): string {
  const result = runGlab(args);
  if (result.status !== 0) {
    throw new Error(result.stderr.trim() || result.stdout.trim() || `glab ${args.join(' ')} failed`);
  }
  return result.stdout;
}
