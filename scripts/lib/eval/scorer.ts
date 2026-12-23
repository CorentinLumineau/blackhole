import * as path from 'path';
import { readJsonFile } from '../fs.ts';
import { INVENTORY_JSON_PATH } from './enforcement-inventory.ts';
import { DEFAULT_EVALS_REL, checkLock, readLock } from './fixture-lock.ts';
import { replayAll, type ReviewerReplayResult, type WorkerReplayResult } from './replay.ts';
import {
  EVAL_DIMENSIONS,
  SYNTHETIC_SEED_PROVENANCE,
  type DimensionScore,
  type EvalDimension,
  type EvalScoreReport,
  type InventoryDocument,
  type InventoryRow,
  type TestCitation,
  toPosixPath,
} from './types.ts';

export const SCORE_BASELINE_PATH = `${DEFAULT_EVALS_REL}/score-baseline.json`;

const isSyntheticSeed = (provenance?: string): boolean => provenance === SYNTHETIC_SEED_PROVENANCE;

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

interface RowOutcome {
  fixture: string;
  status: 'healthy' | 'known' | 'failing';
  syntheticSeed: boolean;
}

/** What one behavioural citation proves: only a recording of the current prompt, or a unit test, is `behavioural`. */
function citationProof(
  citation: TestCitation,
  outcomes: RowOutcome[] | undefined,
  fixtureSyntheticSeed: Map<string, boolean>,
  notReRecorded: ReadonlySet<string>,
): 'behavioural' | 'notReRecorded' | 'syntheticSeed' {
  if (citation.path) {
    const posix = toPosixPath(citation.path);
    const fxId = path.posix.basename(posix);
    if (fixtureSyntheticSeed.has(fxId)) {
      if (fixtureSyntheticSeed.get(fxId)) return 'syntheticSeed';
      return notReRecorded.has(fxId) ? 'notReRecorded' : 'behavioural';
    }
    if (!posix.startsWith(`${DEFAULT_EVALS_REL}/`)) {
      return 'behavioural';
    }
  }
  if (!outcomes || outcomes.length === 0) return 'behavioural';
  if (outcomes.every((o) => o.syntheticSeed)) return 'syntheticSeed';
  return outcomes.some((o) => !o.syntheticSeed && !notReRecorded.has(o.fixture)) ? 'behavioural' : 'notReRecorded';
}

function proofKindOf(
  row: InventoryRow,
  outcomes: RowOutcome[] | undefined,
  fixtureSyntheticSeed: Map<string, boolean>,
  notReRecorded: ReadonlySet<string>,
): keyof DimensionScore['proof'] {
  const rowCitations = (row.tests ?? []).filter((t) => t.strength === 'row');
  const proofs = rowCitations
    .filter((c) => c.kind === 'behavioural')
    .map((c) => citationProof(c, outcomes, fixtureSyntheticSeed, notReRecorded));
  if (proofs.length > 0) {
    return (['behavioural', 'notReRecorded'] as const).find((p) => proofs.includes(p)) ?? 'syntheticSeed';
  }
  return rowCitations.length > 0 ? 'registration' : 'none';
}

const blankDimension = (): DimensionScore => ({
  rows: 0,
  proof: { behavioural: 0, syntheticSeed: 0, notReRecorded: 0, registration: 0, none: 0 },
  assertionHealth: { healthy: 0, known: 0, failing: 0, applicable: 0 },
  liveCoverage: { covered: 0, syntheticSeed: 0, known: 0, failing: 0, staleLock: 0, notReRecorded: 0, none: 0 },
});

export interface ScoreInput {
  rows: InventoryRow[];
  workers: WorkerReplayResult[];
  reviewers: ReviewerReplayResult[];
  lockFresh: Record<string, boolean>;
  /** Fixtures whose recording predates their current prompt (`FixtureLockCheckItem.notReRecorded`). */
  notReRecorded?: ReadonlySet<string>;
}

/**
 * Computes separate `assertionHealth` and `liveCoverage` metrics per dimension (`quality`,
 * `security`, `UX`, `workflow`, and `reviewer`). The two numbers are never merged, and
 * `synthetic-seed` fixtures are tracked separately from re-recorded behavioural proof (ADR-135 §3).
 */
export function scoreDimensions(input: ScoreInput): EvalScoreReport {
  const dimensions = Object.fromEntries(EVAL_DIMENSIONS.map((d) => [d, blankDimension()])) as Record<
    EvalDimension,
    DimensionScore
  >;

  const fixtureSyntheticSeed = new Map<string, boolean>();
  for (const w of input.workers) fixtureSyntheticSeed.set(w.id, isSyntheticSeed(w.provenance));
  for (const rev of input.reviewers) fixtureSyntheticSeed.set(rev.id, isSyntheticSeed(rev.provenance));

  // Gather per-row outcomes from both worker and reviewer incident fixtures
  const byRow = new Map<string, RowOutcome[]>();

  for (const w of input.workers) {
    const syntheticSeed = isSyntheticSeed(w.provenance);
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
      byRow.set(rowId, [...(byRow.get(rowId) ?? []), { fixture: w.id, status, syntheticSeed }]);
    }
  }

  for (const rev of input.reviewers) {
    if (rev.reviewerKind !== 'incident') continue;
    const syntheticSeed = isSyntheticSeed(rev.provenance);
    for (const rowId of rev.expected_vcodes) {
      const failedThisRow =
        Boolean(rev.error) ||
        rev.missing.includes(rowId) ||
        rev.underSeverity.some((u) => u.startsWith(rowId));
      const status: 'healthy' | 'failing' = failedThisRow ? 'failing' : 'healthy';
      byRow.set(rowId, [...(byRow.get(rowId) ?? []), { fixture: rev.id, status, syntheticSeed }]);
    }
  }

  const notReRecorded = input.notReRecorded ?? new Set<string>();
  const reRecorded = (fixture: string): boolean => !notReRecorded.has(fixture);

  for (const row of input.rows) {
    const dim = dimensions[dimensionOf(row)];
    dim.rows += 1;

    const outcomes = byRow.get(row.id);
    dim.proof[proofKindOf(row, outcomes, fixtureSyntheticSeed, notReRecorded)] += 1;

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
    else if (status === 'healthy') {
      if (outcomes.some((o) => !o.syntheticSeed && reRecorded(o.fixture))) dim.liveCoverage.covered += 1;
      else if (outcomes.some((o) => !reRecorded(o.fixture))) dim.liveCoverage.notReRecorded += 1;
      else dim.liveCoverage.syntheticSeed += 1;
    } else dim.liveCoverage[status] += 1;
  }

  const incidents = input.reviewers.filter((r) => r.reviewerKind === 'incident');
  const clean = input.reviewers.filter((r) => r.reviewerKind === 'clean');
  const revPassing = input.reviewers.filter((r) => r.pass).length;
  const revFailing = input.reviewers.filter((r) => !r.pass).length;
  const cleanBlocks = clean.reduce((sum, r) => sum + r.cleanBlocksCount, 0);
  const revRecorded = input.reviewers.filter(
    (r) => r.pass && input.lockFresh[r.id] === true && !isSyntheticSeed(r.provenance),
  );
  const revNotReRecorded = revRecorded.filter((r) => !reRecorded(r.id)).length;
  const revSyntheticSeed = input.reviewers.filter(
    (r) => r.pass && input.lockFresh[r.id] === true && isSyntheticSeed(r.provenance),
  ).length;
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
        covered: revRecorded.length - revNotReRecorded,
        syntheticSeed: revSyntheticSeed,
        staleLock: revStale,
        notReRecorded: revNotReRecorded,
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
    } else if (
      c.liveCoverage.covered + c.liveCoverage.syntheticSeed <
      b.liveCoverage.covered + (b.liveCoverage.syntheticSeed ?? 0)
    ) {
      regressions.push(
        `${dim}: liveCoverage.syntheticSeed dropped from ${b.liveCoverage.syntheticSeed ?? 0} to ${c.liveCoverage.syntheticSeed} without graduating to covered`,
      );
    }
    if (c.liveCoverage.failing > b.liveCoverage.failing) {
      regressions.push(`${dim}: liveCoverage.failing rose from ${b.liveCoverage.failing} to ${c.liveCoverage.failing}`);
    }
    if (c.liveCoverage.staleLock > b.liveCoverage.staleLock) {
      regressions.push(`${dim}: liveCoverage.staleLock rose from ${b.liveCoverage.staleLock} to ${c.liveCoverage.staleLock}`);
    }
    if (c.proof.behavioural < b.proof.behavioural) {
      regressions.push(`${dim}: proof.behavioural dropped from ${b.proof.behavioural} to ${c.proof.behavioural}`);
    } else if (
      c.proof.behavioural + c.proof.syntheticSeed + c.proof.notReRecorded <
      b.proof.behavioural + (b.proof.syntheticSeed ?? 0) + (b.proof.notReRecorded ?? 0)
    ) {
      regressions.push(
        `${dim}: proof.syntheticSeed dropped from ${b.proof.syntheticSeed ?? 0} to ${c.proof.syntheticSeed} without graduating to behavioural`,
      );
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
    } else if (
      cr.liveCoverage.covered + cr.liveCoverage.syntheticSeed <
      br.liveCoverage.covered + (br.liveCoverage.syntheticSeed ?? 0)
    ) {
      regressions.push(
        `reviewer: liveCoverage.syntheticSeed dropped from ${br.liveCoverage.syntheticSeed ?? 0} to ${cr.liveCoverage.syntheticSeed} without graduating to covered`,
      );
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
    const lines = [title, `  ${pad('dimension', 11)}${cols.map((c) => pad(c, 15)).join('')}`];
    for (const d of EVAL_DIMENSIONS) {
      lines.push(`  ${pad(d, 11)}${cols.map((c) => pad(cell(score.dimensions[d], c), 15)).join('')}`);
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
      'Live coverage (lock-fresh recorded fixtures; syntheticSeed tracked separately):',
      ['covered', 'syntheticSeed', 'known', 'failing', 'staleLock', 'notReRecorded', 'none'],
      (d, c) => d.liveCoverage[c as keyof DimensionScore['liveCoverage']],
    ),
    table(
      'Row proof composition (syntheticSeed separated from re-recorded behavioural proof):',
      ['rows', 'behavioural', 'syntheticSeed', 'notReRecorded', 'registration', 'none'],
      (d, c) => (c === 'rows' ? d.rows : d.proof[c as keyof DimensionScore['proof']]),
    ),
    `Reviewer dimension (${r.fixtures} fixtures: ${r.incidents} incidents, ${r.clean} clean):`,
    `  assertionHealth: passing=${r.assertionHealth.passing} failing=${r.assertionHealth.failing} cleanBlocks=${r.assertionHealth.cleanBlocks}`,
    `  liveCoverage:    covered=${r.liveCoverage.covered} syntheticSeed=${r.liveCoverage.syntheticSeed} staleLock=${r.liveCoverage.staleLock} notReRecorded=${r.liveCoverage.notReRecorded}`,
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
    notReRecorded: new Set(Object.entries(lockCheck.fixtures).filter(([, f]) => f.notReRecorded).map(([id]) => id)),
  };
}
