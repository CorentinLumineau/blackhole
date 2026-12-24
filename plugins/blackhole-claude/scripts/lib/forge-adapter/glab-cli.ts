import { spawnSync } from 'child_process';
import {
  FORGE_CLI_MAX_BUFFER,
  forgeSpawnFailure,
  parseForgeJson,
  resolveForgeTimeoutMs,
  toForgeSpawnResult,
  type ForgeSpawnResult,
} from './spawn.ts';

export type GlabSpawnResult = ForgeSpawnResult;

export type GlabOptions = { timeoutMs?: number; input?: string };

/** Sole `glab` spawn site for the GitLab forge backend (ADR-027, #681). `input` is what the command reads on its standard input. */
export function runGlab(args: string[], options?: GlabOptions): GlabSpawnResult {
  const result = spawnSync('glab', args, {
    encoding: 'utf-8',
    maxBuffer: FORGE_CLI_MAX_BUFFER,
    timeout: resolveForgeTimeoutMs(options?.timeoutMs),
    env: process.env,
    ...(options?.input === undefined ? {} : { input: options.input }),
  });
  return toForgeSpawnResult('glab', args, result);
}

/** For the commands that know `--output json`; `issue create` and `mr create` do not. */
export function runGlabJson<T>(args: string[], options?: { timeoutMs?: number }): T {
  const jsonArgs = args.includes('--output') ? args : [...args, '--output', 'json'];
  const result = runGlab(jsonArgs, options);
  if (result.status !== 0) throw forgeSpawnFailure(result, `glab ${args.join(' ')} failed`, options?.timeoutMs);
  const parsed = parseForgeJson<T>(result.stdout, `glab ${args.join(' ')}`);
  if (parsed === null) throw new Error(`glab ${args.join(' ')}: empty JSON response`);
  return parsed;
}

export function runGlabText(args: string[], options?: GlabOptions): string {
  const result = runGlab(args, options);
  if (result.status !== 0) throw forgeSpawnFailure(result, `glab ${args.join(' ')} failed`, options?.timeoutMs);
  return result.stdout;
}
