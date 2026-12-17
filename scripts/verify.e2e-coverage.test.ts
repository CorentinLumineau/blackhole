import { describe, expect, test } from 'bun:test';
import { checkE2eCoverage, runChecks } from './checks/e2e-coverage.check.ts';

// V-E2E-01: the check passes on the committed tree and fails on an unmapped unit or a dangling tag.

const inventory = [{ kind: 'script' as const, id: 'orphan' }];

describe('V-E2E-01 e2e coverage check', () => {
  test('passes on the committed baseline', () => {
    const results = runChecks();
    expect(results.map((r) => r.id)).toEqual(['V-E2E-01']);
    expect(results[0].ok).toBe(true);
  });

  test('an unmapped unit missing from the baseline fails the check', () => {
    const result = checkE2eCoverage({ inventory, scenarios: [], baseline: { version: 1, uncovered: [] } });
    expect(result.ok).toBe(false);
    expect(result.detail).toBe('unmapped script orphan: no covering case and not in e2e/coverage-baseline.json');
  });

  test('a tier route naming no script fails the check', () => {
    const scriptRoutes = { ghost: { tier: 'T1', reason: 'removed script' } };
    const result = checkE2eCoverage({ inventory, scenarios: [], baseline: { version: 1, uncovered: ['script:orphan'] }, scriptRoutes });
    expect(result.ok).toBe(false);
    expect(result.detail).toBe('script route "ghost" names no script in scripts/; remove it from SCRIPT_TIER_ROUTES');
  });

  test('a dangling tag fails the check', () => {
    const scenarios = [{ id: 's1', assert: [{ covers: ['script:ghost'], expect: { exit: 0 } }] }];
    const result = checkE2eCoverage({ inventory, scenarios, baseline: { version: 1, uncovered: ['script:orphan'] } });
    expect(result.ok).toBe(false);
    expect(result.detail).toContain('dangling tag "script:ghost"');
  });
});
