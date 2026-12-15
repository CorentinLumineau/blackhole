import { describe, expect, test } from 'bun:test';
import { runChecks } from './checks/e2e-coverage.check.ts';
import { evaluateCoverage } from './lib/e2e/coverage.ts';

// V-E2E-01: the check passes on the committed tree and fails on an uncovered, unbaselined unit.

describe('V-E2E-01 e2e coverage check', () => {
  test('passes on the committed baseline and says baseline growth is left to pr-lint', () => {
    const results = runChecks();
    expect(results).toHaveLength(1);
    expect(results[0].id).toBe('V-E2E-01');
    expect(results[0].ok).toBe(true);
    expect(results[0].detail).toContain('pr-lint');
  });

  test('an uncovered unit missing from the baseline fails', () => {
    const failures = evaluateCoverage({
      inventory: [{ kind: 'script', id: 'orphan' }],
      scenarios: [],
      baseline: { version: 1, uncovered: [] },
    });
    expect(failures).toEqual(['unmapped script orphan: no covering case and not in e2e/coverage-baseline.json']);
  });
});
