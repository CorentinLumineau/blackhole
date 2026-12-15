import { evaluateCoverage, type Baseline, type ScenarioCoverage, type Unit } from '../lib/e2e/coverage.ts';
import { loadBaseline, loadInventory, loadScenarios } from '../lib/e2e/coverage-inputs.ts';
import { root, type CheckResult } from './check-utils.ts';

// V-E2E-01 (ADR-053): every unit the behaviour e2e suite must cover is covered by a scenario
// assertion or listed in the ratchet baseline, and tags are well-formed. Baseline growth needs
// the PR's base ref, which a shallow verify checkout lacks, so scripts/pr-lint.sh enforces it.

export type E2eCoverageInputs = { inventory: Unit[]; scenarios: ScenarioCoverage[]; baseline: Baseline };

export const checkE2eCoverage = (
  inputs: E2eCoverageInputs = { inventory: loadInventory(root), scenarios: loadScenarios(root), baseline: loadBaseline(root) },
): CheckResult => {
  const failures = evaluateCoverage(inputs);
  return failures.length
    ? { id: 'V-E2E-01', ok: false, detail: failures.join('; ') }
    : { id: 'V-E2E-01', ok: true, detail: 'baseline growth is not compared here (no base ref); pr-lint enforces it on pull requests' };
};

export const runChecks = (): CheckResult[] => [checkE2eCoverage()];
