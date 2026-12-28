import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { DEFAULT_EVALS_REL, discoverFixtures } from './lib/eval/fixture-lock.ts';
import { summarizeRun } from './lib/eval/fixture-spec.ts';
import {
  formatEffortReport,
  formatLiveReport,
  summariseTrials,
  type EffortRun,
  type LiveTrialOutcome,
} from './lib/eval/live-tier.ts';
import { replayReviewerFixture, replayWorkerFixture } from './lib/eval/replay.ts';
import { collectScoreInputs, formatScoreReport, scoreDimensions } from './lib/eval/scorer.ts';
import { EvalInfraError } from './lib/eval/types.ts';
import {
  DEFAULT_PLUGIN_REL,
  EFFORT_LEVELS,
  assertPluginBuilt,
  recordFixtures,
  verifyOAuthAvailable,
  type ClaudeRunner,
  type EffortLevel,
} from './eval-record.ts';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const USAGE =
  'Usage: bun run eval:live [--fixtures <id1,id2>] [--k <3..5>] [--effort <low,medium,high>] [--repo-root <dir>]';
const VALUE_FLAGS = ['fixtures', 'k', 'effort', 'repo-root'] as const;

export interface LiveRunOptions {
  repoRoot: string;
  fixtureIds: string[];
  k: number;
  /** Runs every trial once per level and reports what each level costs. Empty: the agent file's own level. */
  efforts?: EffortLevel[];
  runner?: ClaudeRunner;
  skipAuthCheck?: boolean;
  env?: NodeJS.ProcessEnv;
}

export interface LiveRunDeps {
  assertPluginBuilt?: typeof assertPluginBuilt;
  recordFixtures?: typeof recordFixtures;
}

export async function runLiveTrials(
  options: LiveRunOptions,
  deps: LiveRunDeps = {},
): Promise<{
  report: string;
  hasFailure: boolean;
}> {
  const env = options.env ?? process.env;
  if (!options.skipAuthCheck) verifyOAuthAvailable(env);

  const srcEvals = path.join(options.repoRoot, DEFAULT_EVALS_REL);
  const all = discoverFixtures(srcEvals);
  const targets = options.fixtureIds.length
    ? all.filter((f) => options.fixtureIds.includes(f.id))
    : all.slice(0, 3);

  if (targets.length === 0) {
    throw new Error(`No matching fixtures found under ${srcEvals}`);
  }

  const checkPluginBuilt = deps.assertPluginBuilt ?? assertPluginBuilt;
  const runRecordFixtures = deps.recordFixtures ?? recordFixtures;
  if (options.k > 0) {
    checkPluginBuilt(options.repoRoot, path.join(options.repoRoot, DEFAULT_PLUGIN_REL));
  }

  const trials: LiveTrialOutcome[] = [];
  const runs: EffortRun[] = [];
  const levels = options.efforts?.length ? options.efforts : [undefined];

  for (const [trial, effort] of Array.from({ length: options.k }, (_, i) => levels.map((level) => [i, level] as const)).flat()) {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), `blackhole-live-t${trial}-`));
    try {
      const tmpEvals = path.join(tmpRoot, DEFAULT_EVALS_REL);
      fs.cpSync(srcEvals, tmpEvals, { recursive: true });
      for (const fx of targets) {
        await runRecordFixtures({
          repoRoot: options.repoRoot,
          evalsRoot: tmpEvals,
          only: fx.id,
          force: true,
          effort,
          runner: options.runner,
          skipAuthCheck: true,
          skipBuildCheck: true,
          env,
        });

        const relFromEvals = path.relative(srcEvals, fx.dir);
        const recordedDir = path.join(tmpEvals, relFromEvals);
        const fixture = effort ? `${fx.id}@${effort}` : fx.id;
        const outcomes: LiveTrialOutcome[] = fx.kind === 'worker'
          ? replayWorkerFixture(recordedDir, { repoRoot: options.repoRoot }).results.map((a) => ({ fixture, assertion: a.name, pass: a.status === 'pass' }))
          : [{ fixture, assertion: 'reviewerFindings', pass: replayReviewerFixture(recordedDir, { repoRoot: options.repoRoot }).pass }];
        trials.push(...outcomes);
        if (effort) {
          const { estimatedCostUsd, outputTokens } = summarizeRun(fs.readFileSync(path.join(recordedDir, 'transcript.jsonl'), 'utf-8'));
          runs.push({ fixture: fx.id, effort, pass: outcomes.every((o) => o.pass), costUsd: estimatedCostUsd, outputTokens });
        }
      }
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  }

  const rows = summariseTrials(trials);
  const offlineScore = scoreDimensions(collectScoreInputs(options.repoRoot));
  const report = [
    formatLiveReport(rows),
    ...(runs.length ? [formatEffortReport(runs)] : []),
    '## Offline Dimension Score Snapshot',
    '',
    '```text',
    formatScoreReport(offlineScore),
    '```',
  ].join('\n');

  return {
    report,
    hasFailure: rows.some((r) => r.verdict === 'FAIL'),
  };
}

export async function runCli(
  argv: string[],
  overrides: Partial<Pick<LiveRunOptions, 'runner' | 'skipAuthCheck' | 'env'>> = {},
): Promise<number> {
  const flags = parseFlags(argv);
  const unknown = unknownFlagKeys(flags, [...VALUE_FLAGS]);
  if (unknown.length > 0) {
    console.error(`Unknown flag(s): ${unknown.join(', ')}\n${USAGE}`);
    return 2;
  }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--' || !arg.startsWith('--')) {
      console.error(`Unexpected argument: ${arg}\n${USAGE}`);
      return 2;
    }
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) {
      console.error(`${arg} requires a value\n${USAGE}`);
      return 2;
    }
    i++;
  }
  if (flags['repo-root'] !== undefined && (typeof flags['repo-root'] !== 'string' || flags['repo-root'].trim() === '')) {
    console.error(`--repo-root requires a non-empty value\n${USAGE}`);
    return 2;
  }
  const repoRoot = typeof flags['repo-root'] === 'string' ? path.resolve(flags['repo-root']) : REPO_ROOT;
  const k = typeof flags.k === 'string' ? Number(flags.k) : 3;
  if (!Number.isInteger(k) || k < 1 || k > 10) {
    console.error(`--k must be an integer between 1 and 10\n${USAGE}`);
    return 2;
  }
  const efforts = flags.effort === undefined ? [] : String(flags.effort).split(',');
  if (new Set(efforts).size !== efforts.length || !efforts.every((e): e is EffortLevel => (EFFORT_LEVELS as readonly string[]).includes(e))) {
    console.error(`--effort takes each level at most once, from ${EFFORT_LEVELS.join(', ')}\n${USAGE}`);
    return 2;
  }
  const fixtureIds =
    typeof flags.fixtures === 'string'
      ? flags.fixtures
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : [];
  if (flags.fixtures !== undefined && fixtureIds.length === 0) {
    console.error(`--fixtures requires at least one non-empty fixture id\n${USAGE}`);
    return 2;
  }

  try {
    const res = await runLiveTrials({
      repoRoot,
      fixtureIds,
      k,
      efforts,
      ...overrides,
    });
    console.log(res.report);
    return res.hasFailure ? 1 : 0;
  } catch (e) {
    if (e instanceof EvalInfraError) {
      console.error(`INFRA(${e.kind}): ${e.message}`);
      return 2;
    }
    console.error(e instanceof Error ? e.message : String(e));
    return 1;
  }
}

if (import.meta.main) {
  process.exit(await runCli(process.argv.slice(2)));
}
