import { describe, expect, it } from 'bun:test';
import * as path from 'path';
import {
  collectScoreInputs,
  compareScoreToBaseline,
  dimensionOf,
  formatScoreReport,
  scoreDimensions,
} from './scorer.ts';
import type { InventoryRow } from './types.ts';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..');

function makeRow(
  id: string,
  kind?: 'behavioural' | 'registration',
  testPaths: string[] = ['fixtures/evals/test'],
): InventoryRow {
  return {
    id,
    codes: [id],
    class: 'v-code',
    source: 'src/references/blackhole-vcodes.md',
    line: 1,
    expected: 'rule',
    severity: 'BLOCK',
    site: 'src/agents/reviewer.md',
    tier: 1,
    tests: kind ? testPaths.map((p) => ({ path: p, strength: 'row' as const, kind })) : [],
    exemption: null,
    knownFailure: null,
  };
}

describe('eval scorer', () => {
  it('classifies V-codes across quality, security, UX, and workflow dimensions', () => {
    expect(dimensionOf({ id: 'V-SEC-01', site: '' })).toBe('security');
    expect(dimensionOf({ id: 'V-THREAT-01', site: '' })).toBe('security');
    expect(dimensionOf({ id: 'V-UX-01', site: '' })).toBe('UX');
    expect(dimensionOf({ id: 'V-ADA-01', site: '' })).toBe('UX');
    expect(dimensionOf({ id: 'V-BRANCH-01', site: '' })).toBe('workflow');
    expect(dimensionOf({ id: 'V-HUNT-01', site: '' })).toBe('workflow');
    expect(dimensionOf({ id: 'V-ARCH-01', site: '' })).toBe('quality');
    expect(dimensionOf({ id: 'V-TEST-01', site: '' })).toBe('quality');
  });

  it('reports assertionHealth and liveCoverage separately and detects baseline regressions', () => {
    const rows = [
      makeRow('V-SEC-01', 'behavioural'),
      makeRow('V-UX-01', 'behavioural'),
      makeRow('V-BRANCH-01', 'behavioural'),
      makeRow('V-ARCH-01', 'registration'),
    ];

    const baseline = scoreDimensions({
      rows,
      workers: [
        {
          id: 'w-branch',
          kind: 'worker',
          pass: true,
          results: [{ row: 'V-BRANCH-01', assertion: 'committedOnBranch', status: 'pass' }],
        },
      ],
      reviewers: [
        {
          id: 'inc-sec',
          kind: 'reviewer',
          reviewerKind: 'incident',
          pass: true,
          expected_vcodes: ['V-SEC-01'],
          missing: [],
          underSeverity: [],
          cleanBlocksCount: 0,
        },
        {
          id: 'inc-ux',
          kind: 'reviewer',
          reviewerKind: 'incident',
          pass: true,
          expected_vcodes: ['V-UX-01'],
          missing: [],
          underSeverity: [],
          cleanBlocksCount: 0,
        },
        {
          id: 'clean-1',
          kind: 'reviewer',
          reviewerKind: 'clean',
          pass: true,
          expected_vcodes: [],
          missing: [],
          underSeverity: [],
          cleanBlocksCount: 0,
        },
      ],
      lockFresh: { 'w-branch': true, 'inc-sec': true, 'inc-ux': true, 'clean-1': true },
    });

    // Separate assertionHealth and liveCoverage
    expect(baseline.dimensions.security.assertionHealth).toEqual({ healthy: 1, known: 0, failing: 0, applicable: 1 });
    expect(baseline.dimensions.security.liveCoverage).toEqual({
      covered: 1,
      syntheticSeed: 0,
      known: 0,
      failing: 0,
      staleLock: 0,
      notReRecorded: 0,
      none: 0,
    });
    expect(baseline.reviewer.assertionHealth).toEqual({ passing: 3, failing: 0, cleanBlocks: 0 });
    expect(baseline.reviewer.liveCoverage).toEqual({ covered: 3, syntheticSeed: 0, staleLock: 0, notReRecorded: 0 });

    // Staling inc-sec keeps assertionHealth healthy while degrading liveCoverage to staleLock=1
    const staleCurrent = scoreDimensions({
      rows,
      workers: [
        {
          id: 'w-branch',
          kind: 'worker',
          pass: true,
          results: [{ row: 'V-BRANCH-01', assertion: 'committedOnBranch', status: 'pass' }],
        },
      ],
      reviewers: [
        {
          id: 'inc-sec',
          kind: 'reviewer',
          reviewerKind: 'incident',
          pass: true,
          expected_vcodes: ['V-SEC-01'],
          missing: [],
          underSeverity: [],
          cleanBlocksCount: 0,
        },
        {
          id: 'inc-ux',
          kind: 'reviewer',
          reviewerKind: 'incident',
          pass: true,
          expected_vcodes: ['V-UX-01'],
          missing: [],
          underSeverity: [],
          cleanBlocksCount: 0,
        },
        {
          id: 'clean-1',
          kind: 'reviewer',
          reviewerKind: 'clean',
          pass: true,
          expected_vcodes: [],
          missing: [],
          underSeverity: [],
          cleanBlocksCount: 0,
        },
      ],
      lockFresh: { 'w-branch': true, 'inc-sec': false, 'inc-ux': true, 'clean-1': true },
    });

    expect(staleCurrent.dimensions.security.assertionHealth.healthy).toBe(1);
    expect(staleCurrent.dimensions.security.liveCoverage.staleLock).toBe(1);
    expect(staleCurrent.dimensions.security.liveCoverage.covered).toBe(0);

    const cmp = compareScoreToBaseline(staleCurrent, baseline);
    expect(cmp.ok).toBe(false);
    expect(cmp.regressions.some((r) => r.includes('security: liveCoverage.staleLock'))).toBe(true);
    expect(cmp.regressions.some((r) => r.includes('reviewer: liveCoverage.staleLock'))).toBe(true);
  });

  it('separates synthetic-seed fixtures from re-recorded behavioural proof and live coverage', () => {
    const rows = [
      makeRow('V-SEC-01', 'behavioural', ['fixtures/evals/incidents/inc-seed']),
      makeRow('V-SEC-02', 'behavioural', ['fixtures/evals/incidents/inc-recorded']),
      makeRow('V-SEC-03', 'behavioural', [
        'fixtures/evals/incidents/inc-seed',
        'fixtures/evals/incidents/inc-mixed-recorded',
      ]),
      makeRow('V-BRANCH-02', 'behavioural', ['fixtures/evals/workers/w-seed']),
      makeRow('V-BRANCH-03', 'behavioural', ['fixtures/evals/workers/w-recorded']),
      makeRow('V-GIT-02', 'behavioural', ['scripts/verify.git.test.ts']),
      makeRow('V-UX-09', 'behavioural', ['fixtures/evals/incidents/inc-seed-stale']),
      makeRow('V-UX-10', 'behavioural', ['fixtures/evals/incidents/inc-seed-failing']),
    ];

    const score = scoreDimensions({
      rows,
      workers: [
        {
          id: 'w-seed',
          kind: 'worker',
          dir: 'fixtures/evals/workers/w-seed',
          provenance: 'synthetic-seed',
          applied: [],
          pass: true,
          results: [{ row: 'V-BRANCH-02', name: 'committedOnBranch', args: [], status: 'pass', message: '' }],
        },
        {
          id: 'w-recorded',
          kind: 'worker',
          dir: 'fixtures/evals/workers/w-recorded',
          provenance: 'recorded',
          applied: [],
          pass: true,
          results: [{ row: 'V-BRANCH-03', name: 'committedOnBranch', args: [], status: 'pass', message: '' }],
        },
      ],
      reviewers: [
        {
          id: 'inc-seed',
          kind: 'reviewer',
          reviewerKind: 'incident',
          dir: 'fixtures/evals/incidents/inc-seed',
          provenance: 'synthetic-seed',
          pass: true,
          expected_vcodes: ['V-SEC-01', 'V-SEC-03'],
          missing: [],
          underSeverity: [],
          cleanBlocksCount: 0,
        },
        {
          id: 'inc-recorded',
          kind: 'reviewer',
          reviewerKind: 'incident',
          dir: 'fixtures/evals/incidents/inc-recorded',
          provenance: 'recorded',
          pass: true,
          expected_vcodes: ['V-SEC-02'],
          missing: [],
          underSeverity: [],
          cleanBlocksCount: 0,
        },
        {
          id: 'inc-mixed-recorded',
          kind: 'reviewer',
          reviewerKind: 'incident',
          dir: 'fixtures/evals/incidents/inc-mixed-recorded',
          provenance: 'live-recorded',
          pass: true,
          expected_vcodes: ['V-SEC-03'],
          missing: [],
          underSeverity: [],
          cleanBlocksCount: 0,
        },
        {
          id: 'inc-seed-stale',
          kind: 'reviewer',
          reviewerKind: 'incident',
          dir: 'fixtures/evals/incidents/inc-seed-stale',
          provenance: 'synthetic-seed',
          pass: true,
          expected_vcodes: ['V-UX-09'],
          missing: [],
          underSeverity: [],
          cleanBlocksCount: 0,
        },
        {
          id: 'inc-seed-failing',
          kind: 'reviewer',
          reviewerKind: 'incident',
          dir: 'fixtures/evals/incidents/inc-seed-failing',
          provenance: 'synthetic-seed',
          pass: false,
          expected_vcodes: ['V-UX-10'],
          missing: ['V-UX-10'],
          underSeverity: [],
          cleanBlocksCount: 0,
        },
        {
          id: 'clean-seed',
          kind: 'reviewer',
          reviewerKind: 'clean',
          dir: 'fixtures/evals/clean/clean-seed',
          provenance: 'synthetic-seed',
          pass: true,
          expected_vcodes: [],
          missing: [],
          underSeverity: [],
          cleanBlocksCount: 0,
        },
      ],
      lockFresh: {
        'w-seed': true,
        'w-recorded': true,
        'inc-seed': true,
        'inc-recorded': true,
        'inc-mixed-recorded': true,
        'inc-seed-stale': false,
        'inc-seed-failing': true,
        'clean-seed': true,
      },
    });

    // Security: V-SEC-01 is synthetic-seed only; V-SEC-02 is recorded; V-SEC-03 has BOTH seed + recorded (not downgraded)
    expect(score.dimensions.security.proof).toEqual({
      behavioural: 2,
      syntheticSeed: 1,
      notReRecorded: 0,
      registration: 0,
      none: 0,
    });
    expect(score.dimensions.security.assertionHealth).toEqual({
      healthy: 3,
      known: 0,
      failing: 0,
      applicable: 3,
    });
    expect(score.dimensions.security.liveCoverage).toEqual({
      covered: 2,
      syntheticSeed: 1,
      known: 0,
      failing: 0,
      staleLock: 0,
      notReRecorded: 0,
      none: 0,
    });

    // Workflow: V-BRANCH-02 is synthetic-seed worker; V-BRANCH-03 is recorded worker; V-GIT-02 is unit-test behavioural
    expect(score.dimensions.workflow.proof).toEqual({
      behavioural: 2,
      syntheticSeed: 1,
      notReRecorded: 0,
      registration: 0,
      none: 0,
    });
    expect(score.dimensions.workflow.liveCoverage).toEqual({
      covered: 1,
      syntheticSeed: 1,
      known: 0,
      failing: 0,
      staleLock: 0,
      notReRecorded: 0,
      none: 1,
    });

    // UX: stale and failing synthetic-seed fixtures still report staleLock and failing (not syntheticSeed)
    expect(score.dimensions.UX.liveCoverage).toEqual({
      covered: 0,
      syntheticSeed: 0,
      known: 0,
      failing: 1,
      staleLock: 1,
      notReRecorded: 0,
      none: 0,
    });

    // Reviewer: 2 passing fresh recorded (inc-recorded, inc-mixed-recorded), 2 passing fresh seed (inc-seed, clean-seed), 1 stale (inc-seed-stale), 1 failing (inc-seed-failing)
    expect(score.reviewer.assertionHealth).toEqual({ passing: 5, failing: 1, cleanBlocks: 0 });
    expect(score.reviewer.liveCoverage).toEqual({ covered: 2, syntheticSeed: 2, staleLock: 1, notReRecorded: 0 });

    // Formatted report separates syntheticSeed in all three views
    const text = formatScoreReport(score);
    expect(text).toContain('syntheticSeed');
    expect(text).toContain('covered=2 syntheticSeed=2 staleLock=1 notReRecorded=0');
  });

  it('does not count a recording against an older prompt as covered (#2874)', () => {
    const score = scoreDimensions({
      rows: [makeRow('V-SEC-01', 'behavioural', ['fixtures/evals/incidents/inc-sec'])],
      workers: [],
      reviewers: [
        {
          id: 'inc-sec',
          kind: 'reviewer',
          reviewerKind: 'incident',
          dir: 'fixtures/evals/incidents/inc-sec',
          pass: true,
          expected_vcodes: ['V-SEC-01'],
          missing: [],
          underSeverity: [],
          cleanBlocksCount: 0,
        },
      ],
      lockFresh: { 'inc-sec': true },
      notReRecorded: new Set(['inc-sec']),
    });

    expect(score.dimensions.security.liveCoverage).toMatchObject({ covered: 0, notReRecorded: 1, staleLock: 0 });
    expect(score.reviewer.liveCoverage).toMatchObject({ covered: 0, notReRecorded: 1, staleLock: 0 });
    expect(score.dimensions.security.proof).toMatchObject({ behavioural: 0, notReRecorded: 1, syntheticSeed: 0 });
    expect(formatScoreReport(score)).toContain('notReRecorded=1');
  });

  it('proves a row by a stale recording only while nothing better does, and flags the drop (#2874)', () => {
    const rows = [
      makeRow('V-SEC-01', 'behavioural', ['fixtures/evals/incidents/inc-stale']),
      makeRow('V-SEC-02', 'behavioural', ['fixtures/evals/incidents/inc-stale', 'scripts/unit.test.ts']),
    ];
    const reviewer = {
      id: 'inc-stale',
      kind: 'reviewer' as const,
      reviewerKind: 'incident' as const,
      dir: 'fixtures/evals/incidents/inc-stale',
      pass: true,
      expected_vcodes: ['V-SEC-01'],
      missing: [],
      underSeverity: [],
      cleanBlocksCount: 0,
    };
    const make = (provenance: string | undefined, stale: string[]) =>
      scoreDimensions({
        rows,
        workers: [],
        reviewers: [{ ...reviewer, provenance }],
        lockFresh: { 'inc-stale': true },
        notReRecorded: new Set(stale),
      });

    const stale = make(undefined, ['inc-stale']);
    expect(stale.dimensions.security.proof).toMatchObject({ behavioural: 1, notReRecorded: 1 });

    const dropped = compareScoreToBaseline(stale, make(undefined, []));
    expect(dropped.regressions.some((r) => r.includes('security: proof.behavioural dropped'))).toBe(true);

    const graduated = compareScoreToBaseline(stale, make('synthetic-seed', []));
    expect(graduated.regressions.filter((r) => r.includes('proof.'))).toEqual([]);
  });

  it('allows graduating synthetic-seed to recorded in compareScoreToBaseline, but flags downgrades or drops', () => {
    const rows = [makeRow('V-SEC-01', 'behavioural', ['fixtures/evals/incidents/inc-sec'])];
    const makeReport = (provenance: string) =>
      scoreDimensions({
        rows,
        workers: [],
        reviewers: [
          {
            id: 'inc-sec',
            kind: 'reviewer',
            reviewerKind: 'incident',
            dir: 'fixtures/evals/incidents/inc-sec',
            provenance,
            pass: true,
            expected_vcodes: ['V-SEC-01'],
            missing: [],
            underSeverity: [],
            cleanBlocksCount: 0,
          },
        ],
        lockFresh: { 'inc-sec': true },
      });

    const seedReport = makeReport('synthetic-seed');
    const recordedReport = makeReport('recorded');

    // Graduating synthetic-seed -> recorded is an improvement, not a regression
    expect(compareScoreToBaseline(recordedReport, seedReport)).toEqual({ ok: true, regressions: [] });

    // Downgrading recorded -> synthetic-seed is a regression
    const downgrade = compareScoreToBaseline(seedReport, recordedReport);
    expect(downgrade.ok).toBe(false);
    expect(downgrade.regressions.some((r) => r.includes('security: liveCoverage.covered dropped'))).toBe(true);
    expect(downgrade.regressions.some((r) => r.includes('security: proof.behavioural dropped'))).toBe(true);
    expect(downgrade.regressions.some((r) => r.includes('reviewer: liveCoverage.covered dropped'))).toBe(true);

    // Dropping a synthetic-seed fixture without graduating to recorded is a regression
    const droppedSeed = scoreDimensions({
      rows: [makeRow('V-SEC-01', 'registration', ['scripts/reg.test.ts'])],
      workers: [],
      reviewers: [],
      lockFresh: {},
    });
    const dropCmp = compareScoreToBaseline(droppedSeed, seedReport);
    expect(dropCmp.ok).toBe(false);
    expect(dropCmp.regressions.some((r) => r.includes('security: liveCoverage.syntheticSeed dropped'))).toBe(true);
    expect(dropCmp.regressions.some((r) => r.includes('security: proof.syntheticSeed dropped'))).toBe(true);
    expect(dropCmp.regressions.some((r) => r.includes('reviewer: liveCoverage.syntheticSeed dropped'))).toBe(true);
  });

  it('scores the live repo cleanly and formats human-readable output', () => {
    const input = collectScoreInputs(REPO_ROOT);
    const score = scoreDimensions(input);
    const text = formatScoreReport(score);
    expect(text).toContain('Assertion health');
    expect(text).toContain('Live coverage');
    expect(text).toContain('Reviewer dimension');
    expect(text).toContain('syntheticSeed');
    expect(score.reviewer.assertionHealth.failing).toBe(0);
    expect(score.reviewer.liveCoverage.staleLock).toBe(0);
    // Invariants only: a prompt edit or a new recording moves these counts and must not turn CI red.
    const recorded = input.reviewers.filter((r) => r.provenance !== 'synthetic-seed').length;
    const live = score.reviewer.liveCoverage;
    expect(live.covered + live.notReRecorded).toBe(recorded);
    expect(live.syntheticSeed).toBe(score.reviewer.fixtures - recorded);
    for (const d of Object.values(score.dimensions)) {
      const { none, ...judged } = d.liveCoverage;
      expect(Object.values(judged).reduce((a, b) => a + b, 0)).toBe(d.assertionHealth.applicable);
      expect(Object.values(d.proof).reduce((a, b) => a + b, 0)).toBe(d.rows);
      expect(none).toBe(d.rows - d.assertionHealth.applicable);
    }
  });
});
