import * as path from 'path';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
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

export async function runCli(
  argv: string[],
  overrides: Partial<Pick<RecordOptions, 'runner' | 'skipAuthCheck' | 'env'>> = {},
): Promise<number> {
  const flags = parseFlags(argv);
  const unknown = unknownFlagKeys(flags, ['only', 'force', 'repo-root', 'evals-root']);
  if (unknown.length > 0) {
    console.error(`Unknown flag(s): ${unknown.join(', ')}\n${USAGE}`);
    return 2;
  }
  const repoRoot = typeof flags['repo-root'] === 'string' ? path.resolve(flags['repo-root']) : REPO_ROOT;
  const evalsRoot =
    typeof flags['evals-root'] === 'string'
      ? path.resolve(flags['evals-root'])
      : path.join(repoRoot, DEFAULT_EVALS_REL);

  try {
    const summary = await recordFixtures({
      repoRoot,
      evalsRoot,
      only: typeof flags.only === 'string' ? flags.only : undefined,
      force: flags.force === true,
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
