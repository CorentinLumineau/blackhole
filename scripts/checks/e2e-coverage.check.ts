import { spawnSync } from 'node:child_process';
import { evaluateCoverage, type Baseline } from '../lib/e2e/coverage.ts';
import { BASELINE_REL, loadBaseline, loadInventory, loadScenarios } from '../lib/e2e/coverage-inputs.ts';
import { root, type CheckResult } from './check-utils.ts';

// V-E2E-01 (ADR-053): every unit the behaviour e2e suite must cover is covered by a scenario
// assertion or listed in the ratchet baseline, tags are well-formed, and the baseline only shrinks.

// The baseline on the base branch, or undefined when it is not reachable (shallow clone, no
// origin/main, file not yet committed there): the grew-check is then skipped, never failed.
const previousBaseline = (): Baseline | undefined => {
  const shown = spawnSync('git', ['-C', root, 'show', `origin/main:${BASELINE_REL}`], { encoding: 'utf8' });
  if (shown.status !== 0) return undefined;
  try {
    return JSON.parse(shown.stdout) as Baseline;
  } catch {
    return undefined;
  }
};

const checkE2eCoverage = (): CheckResult => {
  const failures = evaluateCoverage({
    inventory: loadInventory(root),
    scenarios: loadScenarios(root),
    baseline: loadBaseline(root),
    previous: previousBaseline(),
  });
  return failures.length
    ? { id: 'V-E2E-01', ok: false, detail: failures.join('; ') }
    : { id: 'V-E2E-01', ok: true };
};

export const runChecks = (): CheckResult[] => [checkE2eCoverage()];
