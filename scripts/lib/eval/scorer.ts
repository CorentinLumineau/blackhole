import * as path from 'path';
import { readJsonFile } from '../fs.ts';
import { INVENTORY_JSON_PATH } from './enforcement-inventory.ts';
import { DEFAULT_EVALS_REL, checkLock, readLock } from './fixture-lock.ts';
import { replayAll, type ReviewerReplayResult, type WorkerReplayResult } from './replay.ts';
import {
  EVAL_DIMENSIONS,
  type DimensionScore,
  type EvalDimension,
  type EvalScoreReport,
  type InventoryDocument,
  type InventoryRow,
} from './types.ts';

export const SCORE_BASELINE_PATH = `${DEFAULT_EVALS_REL}/score-baseline.json`;

/** Maps every Blackhole V-code row to one of the four primary dimensions: quality, security, UX, workflow. */
export function dimensionOf(row: Pick<InventoryRow, 'id' | 'site'>): EvalDimension {
  if (/^V-(SEC|THREAT)/.test(row.id)) return 'security';
  if (/^V-(UX|UI|VIS|ADA)/.test(row.id)) return 'UX';
  if (
    /^V-(BRANCH|WORKTREE|GIT|GITFIX|CI|MERGE|HUNT|AUTO|BRIEF|SHAPE|LEDGER|DEFER|STACK|WAVE|RELEASE|STOP|CWDPIN|INVOKE|PROOF|CONFIG|GATE|TREE|INCLUDE|AUDIT|CONTENTGATE|BLASTRADIUS|CTRLCHAR|MPARITY|WATCH|PARETO|PROSE|ADR|DOCHEALTH|DOC-GOV|DOC-04|RULE)/.test(
      row.id,
    )
  ) {
    return 'workflow';
  }
  return 'quality';
}

function proofKindOf(row: InventoryRow): 'behavioural' | 'registration' | 'none' {
  const rowCitations = (row.tests ?? []).filter((t) => t.strength === 'row');
  if (rowCitations.some((c) => c.kind === 'behavioural')) return 'behavioural';
  return rowCitations.length > 0 ? 'registration' : 'none';
}

const blankDimension = (): DimensionScore => ({
  rows: 0,
  proof: { behavioural: 0, registration: 0, none: 0 },
  assertionHealth: { healthy: 0, known: 0, failing: 0, applicable: 0 },
  liveCoverage: { covered: 0, known: 0, failing: 0, staleLock: 0, none: 0 },
});

export interface ScoreInput {
  rows: InventoryRow[];
  workers: WorkerReplayResult[];
  reviewers: ReviewerReplayResult[];
  lockFresh: Record<string, boolean>;
}

/**
 * Computes separate `assertionHealth` and `liveCoverage` metrics per dimension (`quality`,
 * `security`, `UX`, `workflow`, and `reviewer`). The two numbers are never merged.
 */
export function scoreDimensions(input: ScoreInput): EvalScoreReport {
  const dimensions = Object.fromEntries(EVAL_DIMENSIONS.map((d) => [d, blankDimension()])) as Record<
    EvalDimension,
    DimensionScore
  >;

  // Gather per-row outcomes from both worker and reviewer incident fixtures
  const byRow = new Map<string, Array<{ fixture: string; status: 'healthy' | 'known' | 'failing' }>>();

  for (const w of input.workers) {
    const byRowInFixture = new Map<string, Array<'pass' | 'known' | 'fail' | 'error'>>();
    for (const r of w.results) {
      byRowInFixture.set(r.row, [...(byRowInFixture.get(r.row) ?? []), r.status]);
    }
    for (const [rowId, statuses] of byRowInFixture) {
      const status = statuses.some((s) => s === 'fail' || s === 'error')
        ? 'failing'
        : statuses.some((s) => s === 'known')
          ? 'known'
          : 'healthy';
      byRow.set(rowId, [...(byRow.get(rowId) ?? []), { fixture: w.id, status }]);
    }
  }

  for (const rev of input.reviewers) {
    if (rev.reviewerKind !== 'incident') continue;
    for (const rowId of rev.expected_vcodes) {
      const failedThisRow =
        Boolean(rev.error) ||
        rev.missing.includes(rowId) ||
        rev.underSeverity.some((u) => u.startsWith(rowId));
      const status: 'healthy' | 'failing' = failedThisRow ? 'failing' : 'healthy';
      byRow.set(rowId, [...(byRow.get(rowId) ?? []), { fixture: rev.id, status }]);
    }
  }

  for (const row of input.rows) {
    const dim = dimensions[dimensionOf(row)];
    dim.rows += 1;
    dim.proof[proofKindOf(row)] += 1;

    const outcomes = byRow.get(row.id);
    if (!outcomes || outcomes.length === 0) {
      dim.liveCoverage.none += 1;
      continue;
    }

    dim.assertionHealth.applicable += 1;
    const status = outcomes.some((o) => o.status === 'failing')
      ? 'failing'
      : outcomes.some((o) => o.status === 'known')
        ? 'known'
        : 'healthy';
    dim.assertionHealth[status] += 1;

    const allFresh = outcomes.every((o) => input.lockFresh[o.fixture] === true);
    if (!allFresh) dim.liveCoverage.staleLock += 1;
    else if (status === 'healthy') dim.liveCoverage.covered += 1;
    else dim.liveCoverage[status] += 1;
  }

  const incidents = input.reviewers.filter((r) => r.reviewerKind === 'incident');
  const clean = input.reviewers.filter((r) => r.reviewerKind === 'clean');
  const revPassing = input.reviewers.filter((r) => r.pass).length;
  const revFailing = input.reviewers.filter((r) => !r.pass).length;
  const cleanBlocks = clean.reduce((sum, r) => sum + r.cleanBlocksCount, 0);
  const revCovered = input.reviewers.filter((r) => r.pass && input.lockFresh[r.id] === true).length;
  const revStale = input.reviewers.filter((r) => input.lockFresh[r.id] !== true).length;

  return {
    dimensions,
    reviewer: {
      fixtures: input.reviewers.length,
      incidents: incidents.length,
      clean: clean.length,
      assertionHealth: {
        passing: revPassing,
        failing: revFailing,
        cleanBlocks,
      },
      liveCoverage: {
        covered: revCovered,
        staleLock: revStale,
      },
    },
  };
}

export function compareScoreToBaseline(
  current: EvalScoreReport,
  baseline: EvalScoreReport,
): { ok: boolean; regressions: string[] } {
  const regressions: string[] = [];

  for (const dim of EVAL_DIMENSIONS) {
    const c = current.dimensions[dim];
    const b = baseline.dimensions?.[dim];
    if (!b) {
      regressions.push(`${dim}: missing from baseline`);
      continue;
    }
    if (c.assertionHealth.healthy < b.assertionHealth.healthy) {
      regressions.push(`${dim}: assertionHealth.healthy dropped from ${b.assertionHealth.healthy} to ${c.assertionHealth.healthy}`);
    }
    if (c.assertionHealth.failing > b.assertionHealth.failing) {
      regressions.push(`${dim}: assertionHealth.failing rose from ${b.assertionHealth.failing} to ${c.assertionHealth.failing}`);
    }
    if (c.liveCoverage.covered < b.liveCoverage.covered) {
      regressions.push(`${dim}: liveCoverage.covered dropped from ${b.liveCoverage.covered} to ${c.liveCoverage.covered}`);
    }
    if (c.liveCoverage.failing > b.liveCoverage.failing) {
      regressions.push(`${dim}: liveCoverage.failing rose from ${b.liveCoverage.failing} to ${c.liveCoverage.failing}`);
    }
    if (c.liveCoverage.staleLock > b.liveCoverage.staleLock) {
      regressions.push(`${dim}: liveCoverage.staleLock rose from ${b.liveCoverage.staleLock} to ${c.liveCoverage.staleLock}`);
    }
    if (c.proof.behavioural < b.proof.behavioural) {
      regressions.push(`${dim}: proof.behavioural dropped from ${b.proof.behavioural} to ${c.proof.behavioural}`);
    }
    if (c.proof.none > b.proof.none) {
      regressions.push(`${dim}: proof.none rose from ${b.proof.none} to ${c.proof.none}`);
    }
  }

  const cr = current.reviewer;
  const br = baseline.reviewer;
  if (!br) {
    regressions.push('reviewer: missing from baseline');
  } else {
    if (cr.assertionHealth.passing < br.assertionHealth.passing) {
      regressions.push(`reviewer: assertionHealth.passing dropped from ${br.assertionHealth.passing} to ${cr.assertionHealth.passing}`);
    }
    if (cr.assertionHealth.failing > br.assertionHealth.failing) {
      regressions.push(`reviewer: assertionHealth.failing rose from ${br.assertionHealth.failing} to ${cr.assertionHealth.failing}`);
    }
    if (cr.assertionHealth.cleanBlocks > br.assertionHealth.cleanBlocks) {
      regressions.push(`reviewer: assertionHealth.cleanBlocks rose from ${br.assertionHealth.cleanBlocks} to ${cr.assertionHealth.cleanBlocks}`);
    }
    if (cr.liveCoverage.covered < br.liveCoverage.covered) {
      regressions.push(`reviewer: liveCoverage.covered dropped from ${br.liveCoverage.covered} to ${cr.liveCoverage.covered}`);
    }
    if (cr.liveCoverage.staleLock > br.liveCoverage.staleLock) {
      regressions.push(`reviewer: liveCoverage.staleLock rose from ${br.liveCoverage.staleLock} to ${cr.liveCoverage.staleLock}`);
    }
  }

  return { ok: regressions.length === 0, regressions };
}

const pad = (v: unknown, n: number): string => String(v).padEnd(n);

export function formatScoreReport(score: EvalScoreReport): string {
  const table = (
    title: string,
    cols: string[],
    cell: (d: DimensionScore, c: string) => number,
  ): string => {
    const lines = [title, `  ${pad('dimension', 11)}${cols.map((c) => pad(c, 14)).join('')}`];
    for (const d of EVAL_DIMENSIONS) {
      lines.push(`  ${pad(d, 11)}${cols.map((c) => pad(cell(score.dimensions[d], c), 14)).join('')}`);
    }
    return lines.join('\n');
  };

  const r = score.reviewer;
  return [
    'Blackhole Behavioural Eval Score (assertionHealth and liveCoverage reported separately, never merged)',
    table(
      'Assertion health (committed fixture assertions):',
      ['healthy', 'known', 'failing', 'applicable'],
      (d, c) => d.assertionHealth[c as keyof DimensionScore['assertionHealth']],
    ),
    table(
      'Live coverage (lock-fresh recorded fixtures):',
      ['covered', 'known', 'failing', 'staleLock', 'none'],
      (d, c) => d.liveCoverage[c as keyof DimensionScore['liveCoverage']],
    ),
    table(
      'Row proof composition:',
      ['rows', 'behavioural', 'registration', 'none'],
      (d, c) => (c === 'rows' ? d.rows : d.proof[c as keyof DimensionScore['proof']]),
    ),
    `Reviewer dimension (${r.fixtures} fixtures: ${r.incidents} incidents, ${r.clean} clean):`,
    `  assertionHealth: passing=${r.assertionHealth.passing} failing=${r.assertionHealth.failing} cleanBlocks=${r.assertionHealth.cleanBlocks}`,
    `  liveCoverage:    covered=${r.liveCoverage.covered} staleLock=${r.liveCoverage.staleLock}`,
  ].join('\n\n');
}

export function collectScoreInputs(repoRoot: string): ScoreInput {
  const invPath = path.join(repoRoot, INVENTORY_JSON_PATH);
  const inv = readJsonFile(invPath, INVENTORY_JSON_PATH) as InventoryDocument;
  const evalsRoot = path.join(repoRoot, DEFAULT_EVALS_REL);
  const lock = readLock(evalsRoot);
  const lockCheck = checkLock(repoRoot, evalsRoot, lock);
  const replayed = replayAll(evalsRoot, { repoRoot, inventoryPath: invPath });
  const lockFresh = Object.fromEntries(
    Object.entries(lockCheck.fixtures).map(([id, f]) => [id, f.ok]),
  );
  return {
    rows: inv.rows,
    workers: replayed.workers,
    reviewers: replayed.reviewers,
    lockFresh,
  };
}
