import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { DEFAULT_EVALS_REL, discoverFixtures } from './lib/eval/fixture-lock.ts';
import {
  formatLiveReport,
  summariseTrials,
  type LiveTrialOutcome,
} from './lib/eval/live-tier.ts';
import { replayReviewerFixture, replayWorkerFixture } from './lib/eval/replay.ts';
import { collectScoreInputs, formatScoreReport, scoreDimensions } from './lib/eval/scorer.ts';
import { EvalInfraError } from './lib/eval/types.ts';
import { recordFixtures, verifyOAuthAvailable, type ClaudeRunner } from './eval-record.ts';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const USAGE =
  'Usage: bun run eval:live [--fixtures <id1,id2>] [--k <3..5>] [--ablate <rel-path>] [--repo-root <dir>]';

export interface LiveRunOptions {
  repoRoot: string;
  fixtureIds: string[];
  k: number;
  ablate?: string;
  runner?: ClaudeRunner;
  skipAuthCheck?: boolean;
  env?: NodeJS.ProcessEnv;
}

export async function runLiveTrials(options: LiveRunOptions): Promise<{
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

  const trials: LiveTrialOutcome[] = [];

  for (let trial = 0; trial < options.k; trial += 1) {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), `blackhole-live-t${trial}-`));
    try {
      const tmpEvals = path.join(tmpRoot, DEFAULT_EVALS_REL);
      fs.cpSync(srcEvals, tmpEvals, { recursive: true });
      for (const fx of targets) {
        await recordFixtures({
          repoRoot: options.repoRoot,
          evalsRoot: tmpEvals,
          only: fx.id,
          force: true,
          runner: options.runner,
          skipAuthCheck: true,
          env,
        });

        const relFromEvals = path.relative(srcEvals, fx.dir);
        const recordedDir = path.join(tmpEvals, relFromEvals);
        if (fx.kind === 'worker') {
          const r = replayWorkerFixture(recordedDir, { repoRoot: options.repoRoot });
          for (const a of r.results) {
            trials.push({ fixture: fx.id, assertion: a.name, pass: a.status === 'pass' });
          }
        } else {
          const r = replayReviewerFixture(recordedDir, { repoRoot: options.repoRoot });
          trials.push({ fixture: fx.id, assertion: 'reviewerFindings', pass: r.pass });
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
    '## Offline Dimension Score Snapshot',
    '',
    '```text',
    formatScoreReport(offlineScore),
    '```',
    ...(options.ablate ? ['', `Ablation target requested: \`${options.ablate}\``] : []),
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
  const unknown = unknownFlagKeys(flags, ['fixtures', 'k', 'ablate', 'repo-root']);
  if (unknown.length > 0) {
    console.error(`Unknown flag(s): ${unknown.join(', ')}\n${USAGE}`);
    return 2;
  }
  const repoRoot = typeof flags['repo-root'] === 'string' ? path.resolve(flags['repo-root']) : REPO_ROOT;
  const k = typeof flags.k === 'string' ? Number(flags.k) : 3;
  if (!Number.isInteger(k) || k < 1 || k > 10) {
    console.error(`--k must be an integer between 1 and 10\n${USAGE}`);
    return 2;
  }
  const fixtureIds =
    typeof flags.fixtures === 'string'
      ? flags.fixtures
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : [];

  try {
    const res = await runLiveTrials({
      repoRoot,
      fixtureIds,
      k,
      ablate: typeof flags.ablate === 'string' ? flags.ablate : undefined,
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
