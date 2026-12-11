import * as path from 'path';
import {
  checkEnforcementCoverage,
  checkEvalFixtureLocks,
} from '../lib/eval/enforcement-coverage.ts';
import { DEFAULT_EVALS_REL } from '../lib/eval/fixture-lock.ts';
import { replayAll } from '../lib/eval/replay.ts';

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

export const checkFixtureStalenessLocks = (repoRoot: string = root): CheckResult => {
  const res = checkEvalFixtureLocks(repoRoot);
  return res.ok
    ? { id: 'V-EVAL-02', ok: true }
    : { id: 'V-EVAL-02', ok: false, detail: res.failures.join('; ') };
};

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
    ...res.reviewers.filter((r) => !r.pass).map((r) => `reviewer/${r.id}: ${r.error ?? [...r.missing, ...r.underSeverity].join(', ')}`),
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
