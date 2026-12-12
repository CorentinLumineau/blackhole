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

function makeRow(id: string, kind?: 'behavioural' | 'registration'): InventoryRow {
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
    tests: kind ? [{ file: 'fixtures/evals/test', strength: 'row', kind }] : [],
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
    expect(baseline.dimensions.security.liveCoverage).toEqual({ covered: 1, known: 0, failing: 0, staleLock: 0, none: 0 });
    expect(baseline.reviewer.assertionHealth).toEqual({ passing: 3, failing: 0, cleanBlocks: 0 });
    expect(baseline.reviewer.liveCoverage).toEqual({ covered: 3, staleLock: 0 });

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

  it('scores the live repo cleanly and formats human-readable output', () => {
    const score = scoreDimensions(collectScoreInputs(REPO_ROOT));
    const text = formatScoreReport(score);
    expect(text).toContain('Assertion health');
    expect(text).toContain('Live coverage');
    expect(text).toContain('Reviewer dimension');
    expect(score.reviewer.assertionHealth.failing).toBe(0);
    expect(score.reviewer.liveCoverage.staleLock).toBe(0);
  });
});
