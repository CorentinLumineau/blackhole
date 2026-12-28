import * as fs from 'fs';
import * as path from 'path';
import { booleanFlag, parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { readJsonFile } from './lib/fs.ts';
import {
  SCORE_BASELINE_PATH,
  collectScoreInputs,
  compareScoreToBaseline,
  formatScoreReport,
  scoreDimensions,
} from './lib/eval/scorer.ts';
import { EVAL_DIMENSIONS, type EvalScoreReport } from './lib/eval/types.ts';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const USAGE = 'Usage: bun run eval:score [--write-baseline | --compare] [--json] [--repo-root <dir>]';

export function runCli(argv: string[]): number {
  const flags = parseFlags(argv);
  const unknown = unknownFlagKeys(flags, ['write-baseline', 'compare', 'json', 'repo-root']);
  if (unknown.length > 0) {
    console.error(`Unknown flag(s): ${unknown.join(', ')}\n${USAGE}`);
    return 2;
  }

  let writeBaseline: boolean;
  let compare: boolean;
  let json: boolean;
  try {
    writeBaseline = booleanFlag(flags, 'write-baseline');
    compare = booleanFlag(flags, 'compare');
    json = booleanFlag(flags, 'json');
  } catch (e) {
    console.error(`${e instanceof Error ? e.message : String(e)}\n${USAGE}`);
    return 2;
  }

  if (writeBaseline && compare) {
    console.error(`--write-baseline and --compare cannot be combined\n${USAGE}`);
    return 2;
  }

  let repoRoot = REPO_ROOT;
  if ('repo-root' in flags) {
    const rawRepoRoot = flags['repo-root'];
    if (typeof rawRepoRoot !== 'string' || rawRepoRoot.trim() === '') {
      console.error(`--repo-root requires a non-empty directory path\n${USAGE}`);
      return 2;
    }
    repoRoot = path.resolve(rawRepoRoot);
  }

  try {
    const input = collectScoreInputs(repoRoot);
    const current = scoreDimensions(input);
    const baselinePath = path.join(repoRoot, SCORE_BASELINE_PATH);

    if (writeBaseline) {
      const red = EVAL_DIMENSIONS.filter(
        (d) => current.dimensions[d].assertionHealth.failing + current.dimensions[d].liveCoverage.staleLock > 0,
      );
      const reviewerRed =
        current.reviewer.assertionHealth.failing > 0 || current.reviewer.liveCoverage.staleLock > 0;
      if (red.length > 0 || reviewerRed) {
        console.error(
          `Refusing to write baseline with failing assertions or stale locks (${[
            ...red,
            ...(reviewerRed ? ['reviewer'] : []),
          ].join(', ')})`,
        );
        return 1;
      }
      fs.writeFileSync(baselinePath, `${JSON.stringify(current, null, 2)}\n`, 'utf-8');
      console.log(`baseline written: ${SCORE_BASELINE_PATH}`);
      return 0;
    }

    if (json) {
      console.log(JSON.stringify(current, null, 2));
    } else {
      console.log(formatScoreReport(current));
    }

    if (compare) {
      if (!fs.existsSync(baselinePath)) {
        console.error(`baseline ${SCORE_BASELINE_PATH} is missing; run: bun run eval:score --write-baseline`);
        return 2;
      }
      const baseline = readJsonFile(baselinePath, SCORE_BASELINE_PATH) as EvalScoreReport;
      const cmp = compareScoreToBaseline(current, baseline);
      if (!cmp.ok) {
        for (const r of cmp.regressions) console.error(`regression: ${r}`);
        return 1;
      }
    }

    return 0;
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    return 2;
  }
}

if (import.meta.main) {
  process.exit(runCli(process.argv.slice(2)));
}
