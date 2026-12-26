import * as path from 'path';
import { booleanFlag, parseFlags, unknownFlagKeys, type Flags } from './lib/argv-flags.ts';
import { DEFAULT_EVALS_REL } from './lib/eval/fixture-lock.ts';
import { recordFixtures, type RecordOptions, type RecordSummary } from './lib/eval/record-fixtures.ts';
import { EvalInfraError } from './lib/eval/types.ts';

export {
  EFFORT_LEVELS,
  RECORD_ALLOWED_TOOLS,
  RECORD_DISALLOWED_TOOLS,
  buildClaudeArgs,
  defaultClaudeRunner,
  sandboxRunEnv,
  type ClaudeRunRequest,
  type ClaudeRunResponse,
  type ClaudeRunner,
  type EffortLevel,
} from './lib/eval/claude-runner.ts';
export {
  BUILD_INPUTS,
  DEFAULT_PLUGIN_REL,
  assertPluginBuilt,
  verifyOAuthAvailable,
} from './lib/eval/record-preflight.ts';
export {
  recordFixtures,
  type RecordOptions,
  type RecordSummary,
} from './lib/eval/record-fixtures.ts';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const USAGE =
  'Usage: bun run eval:record [--only <fixture-id>] [--force] [--repo-root <dir>] [--evals-root <dir>]';

function printRecordSummary(summary: RecordSummary): void {
  if (summary.skipped.length) console.log(`skipped (fresh): ${summary.skipped.join(', ')}`);
  if (summary.recorded.length) console.log(`recorded: ${summary.recorded.join(', ')}`);
  if (summary.recorded.length === 0 && summary.skipped.length === 0) {
    console.log('no fixtures found');
  }
}

function handleCliError(err: unknown): number {
  if (err instanceof EvalInfraError) {
    console.error(`INFRA(${err.kind}): ${err.message}`);
    return 2;
  }
  console.error(err instanceof Error ? err.message : String(err));
  return 1;
}

function optionalStringFlag(flags: Flags, name: string): string | undefined {
  const value = flags[name];
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`--${name} requires a non-empty value`);
  }
  return value;
}

function parseCliArgs(
  argv: string[],
): { repoRoot: string; evalsRoot: string; only?: string; force: boolean } | { error: string } {
  const flags = parseFlags(argv);
  const unknown = unknownFlagKeys(flags, ['only', 'force', 'repo-root', 'evals-root']);
  if (unknown.length > 0) {
    return { error: `Unknown flag(s): ${unknown.join(', ')}` };
  }
  try {
    const repoRootArg = optionalStringFlag(flags, 'repo-root');
    const evalsRootArg = optionalStringFlag(flags, 'evals-root');
    const only = optionalStringFlag(flags, 'only');
    const force = booleanFlag(flags, 'force');
    const repoRoot = repoRootArg !== undefined ? path.resolve(repoRootArg) : REPO_ROOT;
    const evalsRoot =
      evalsRootArg !== undefined ? path.resolve(evalsRootArg) : path.join(repoRoot, DEFAULT_EVALS_REL);
    return { repoRoot, evalsRoot, only, force };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

export async function runCli(
  argv: string[],
  overrides: Partial<Pick<RecordOptions, 'runner' | 'skipAuthCheck' | 'env'>> = {},
): Promise<number> {
  const parsed = parseCliArgs(argv);
  if ('error' in parsed) {
    console.error(`${parsed.error}\n${USAGE}`);
    return 2;
  }

  try {
    const summary = await recordFixtures({
      repoRoot: parsed.repoRoot,
      evalsRoot: parsed.evalsRoot,
      only: parsed.only,
      force: parsed.force,
      ...overrides,
    });
    printRecordSummary(summary);
    return 0;
  } catch (e) {
    return handleCliError(e);
  }
}

if (import.meta.main) {
  process.exit(await runCli(process.argv.slice(2)));
}
