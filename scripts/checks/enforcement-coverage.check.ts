import * as fs from 'fs';
import * as path from 'path';
import {
  checkEnforcementCoverage,
  checkEvalFixtureLocks,
} from '../lib/eval/enforcement-coverage.ts';
import { DEFAULT_EVALS_REL } from '../lib/eval/fixture-lock.ts';
import { type ReviewerReplayResult, replayAll } from '../lib/eval/replay.ts';
import { SCORE_BASELINE_PATH, collectScoreInputs, compareScoreToBaseline, scoreDimensions } from '../lib/eval/scorer.ts';
import type { EvalScoreReport } from '../lib/eval/types.ts';
import { readJsonFile } from '../lib/fs.ts';

type CheckResult = { id: string; ok: boolean; detail?: string };
const root = path.resolve(import.meta.dirname, '..', '..');

// Blocking behavioural eval gate (mirrors Mercure ADR-135 / Check 51):
//   V-EVAL-01: inventory freshness, row-level proof, and ratcheted exemption budgets
//   V-EVAL-02: per-fixture SHA-256 staleness locks (including cross-cutting canaries)
//   V-EVAL-03: offline Tier 1 replay of all committed reviewer and worker fixtures

export const checkEnforcementInventoryCoverage = (repoRoot: string = root): CheckResult => {
  const res = checkEnforcementCoverage(repoRoot);
  if (!res.ok) {
    return {
      id: 'V-EVAL-01',
      ok: false,
      detail: res.failures.slice(0, 10).join('; ') + (res.failures.length > 10 ? ` (+${res.failures.length - 10} more)` : ''),
    };
  }
  return {
    id: 'V-EVAL-01',
    ok: true,
    detail: `${res.rows} rows (behavioural=${res.provenBehavioural}, registration=${res.provenRegistration}, permanent-exempt=${res.permanentExempt}/${res.budget}, pending=${res.pendingExempt}/${res.pendingBudget}, minRows=${res.minRows})`,
  };
};

/** Never blocks: clearing these takes a paid recording. */
function scoreAdvisories(repoRoot: string): string[] {
  try {
    const input = collectScoreInputs(repoRoot);
    const notes: string[] = [];
    if (input.notReRecorded?.size) notes.push(`advisory: not re-recorded: ${[...input.notReRecorded].sort().join(', ')}`);
    const baselinePath = path.join(repoRoot, SCORE_BASELINE_PATH);
    if (fs.existsSync(baselinePath)) {
      const { regressions } = compareScoreToBaseline(scoreDimensions(input), readJsonFile(baselinePath, SCORE_BASELINE_PATH) as EvalScoreReport);
      if (regressions.length) notes.push(`advisory: eval score below ${SCORE_BASELINE_PATH}: ${regressions.join(', ')}`);
    }
    return notes;
  } catch (e) {
    return [`advisory: eval score not compared (${(e as Error).message})`];
  }
}

export const checkFixtureStalenessLocks = (repoRoot: string = root): CheckResult => {
  const res = checkEvalFixtureLocks(repoRoot);
  const detail = [...res.failures, ...scoreAdvisories(repoRoot)].join('; ');
  return { id: 'V-EVAL-02', ok: res.ok, ...(detail ? { detail } : {}) };
};

function formatReviewerFailure(
  r: Pick<ReviewerReplayResult, 'error' | 'missing' | 'underSeverity' | 'cleanBlocksCount'>,
): string {
  if (r.error) return r.error;
  const parts = [
    ...r.missing,
    ...r.underSeverity,
    ...(r.cleanBlocksCount > 0 ? [`${r.cleanBlocksCount} unexpected BLOCK finding(s) on clean fixture`] : []),
  ];
  return parts.length > 0 ? parts.join(', ') : 'non-complete reviewer status';
}

export const checkOfflineBehaviourReplay = (repoRoot: string = root): CheckResult => {
  const evalsRoot = path.join(repoRoot, DEFAULT_EVALS_REL);
  const res = replayAll(evalsRoot, { repoRoot });
  if (res.ok) {
    return {
      id: 'V-EVAL-03',
      ok: true,
      detail: `${res.reviewers.length} reviewer + ${res.workers.length} worker fixtures replayed offline`,
    };
  }
  const bad = [
    ...res.reviewers.filter((r) => !r.pass).map((r) => `reviewer/${r.id}: ${formatReviewerFailure(r)}`),
    ...res.workers
      .filter((w) => !w.pass)
      .map((w) => `worker/${w.id}: ${w.results.filter((x) => x.status === 'fail' || x.status === 'error').map((x) => x.message).join(', ')}`),
  ];
  return { id: 'V-EVAL-03', ok: false, detail: bad.join('; ') };
};

export const runChecks = (): CheckResult[] => [
  checkEnforcementInventoryCoverage(),
  checkFixtureStalenessLocks(),
  checkOfflineBehaviourReplay(),
];
