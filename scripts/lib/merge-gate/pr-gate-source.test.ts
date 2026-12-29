import { describe, expect, test } from 'bun:test';
import type { RestRunJob, RestWorkflowRunRow } from '../forge-adapter/github-rest.ts';
import {
  evaluateGateSource,
  readGateSource,
  type GateSourceReader,
  type ReadinessGate,
} from './pr-gate-source.ts';
import * as prReadinessModule from './pr-readiness.ts';

const REPO = 'o/r';
const SHA = 'sha7';
const GATE: ReadinessGate = { pending_label: 'owner-pending', approved_label: 'owner-approved', gate_workflow: 'pr-fast-gate' };

const row = (name: string, status = 'completed', conclusion: string | null = 'success') => ({ name, status, conclusion });
const suiteRun = (
  id: number,
  suite: number,
  conclusion: string | null,
  name = 'tests',
  workflow = 5,
  over: Partial<RestWorkflowRunRow> = {},
): RestWorkflowRunRow => ({
  id,
  name,
  status: conclusion === null ? 'in_progress' : 'completed',
  conclusion,
  check_suite_id: suite,
  workflow_id: workflow,
  event: 'pull_request',
  head_branch: 'b',
  pull_requests: [{ number: 7, base: { ref: 'main' } }],
  ...over,
});

const reader = (over: Partial<GateSourceReader> = {}): GateSourceReader => ({
  listCheckRunsSnapshot: () => ({ check_runs: [row('pr-fast-gate / gate')], check_runs_total_count: 1 }),
  listWorkflowRunsForSha: () => [],
  listRunJobs: () => [],
  ...over,
});

describe('evaluateGateSource', () => {
  test('returns checks-unreadable for a failed gate source', () => {
    expect(evaluateGateSource({ error: 'HTTP 502' }, GATE)).toEqual({ gate_run: 'absent', reasons: ['checks-unreadable'] });
  });

  test('produces uniform reasons across check-runs and workflow-runs sources', () => {
    const checkAbsent = evaluateGateSource({ kind: 'check-runs', snapshot: { check_runs: [row('lint')], check_runs_total_count: 1 } }, GATE);
    const runAbsent = evaluateGateSource({ kind: 'workflow-runs', runs: [row('lint')] }, GATE);
    expect(checkAbsent).toEqual({ gate_run: 'absent', reasons: ['gate-absent'] });
    expect(runAbsent).toEqual(checkAbsent);

    const checkMulti = evaluateGateSource(
      {
        kind: 'check-runs',
        snapshot: {
          check_runs: [row('pr-fast-gate / gate', 'completed', 'failure'), row('scan', 'queued', null), row('unit', 'completed', 'failure')],
          check_runs_total_count: 3,
        },
      },
      { ...GATE, gate_workflows: ['pr-fast-gate', 'secret-scan'] },
    );
    const runMulti = evaluateGateSource(
      {
        kind: 'workflow-runs',
        runs: [row('pr-fast-gate', 'completed', 'failure'), row('scan', 'queued', null), row('unit', 'completed', 'failure')],
      },
      { ...GATE, gate_workflows: ['pr-fast-gate', 'secret-scan'] },
    );
    expect(checkMulti).toEqual({
      gate_run: { status: 'completed', conclusion: 'failure' },
      reasons: ['gate-absent', 'checks-pending', 'checks-failed:unit', 'gate-failed:failure'],
    });
    expect(runMulti).toEqual(checkMulti);
  });

  test('a later skip clears a CANCELLED non-gate job only when the gate config lists its name', () => {
    const job = (suite: number, conclusion: string) => ({ ...row('needs-owner (trust)', 'completed', conclusion), id: suite, check_suite: { id: suite } });
    const source = (passing: string) => ({
      kind: 'check-runs' as const,
      snapshot: { check_runs: [row('pr-fast-gate / gate'), job(10, 'cancelled'), job(11, 'skipped')], check_runs_total_count: 3 },
      runs: [suiteRun(100, 10, 'cancelled', 'contract'), suiteRun(101, 11, passing, 'contract')],
    });
    const opted = { ...GATE, cancelled_clears_on_later_skip: ['needs-owner (trust)'] };
    expect(evaluateGateSource(source('success'), opted).reasons).toEqual([]);
    expect(evaluateGateSource(source('success'), GATE).reasons).toEqual(['checks-failed:needs-owner (trust)']);
    expect(evaluateGateSource(source('failure'), opted).reasons).toEqual(['checks-failed:needs-owner (trust)']);
  });

  test('truncated check-runs reports checks-truncated and still appends visible gate-run failure/pending', () => {
    const onlyAbsent = evaluateGateSource(
      { kind: 'check-runs', snapshot: { check_runs: [row('lint')], check_runs_total_count: 50 } },
      GATE,
    );
    expect(onlyAbsent).toEqual({ gate_run: 'absent', reasons: ['checks-truncated'] });

    const withFailedGate = evaluateGateSource(
      { kind: 'check-runs', snapshot: { check_runs: [row('pr-fast-gate / gate', 'completed', null)], check_runs_total_count: 50 } },
      GATE,
    );
    expect(withFailedGate).toEqual({
      gate_run: { status: 'completed', conclusion: null },
      reasons: ['checks-truncated', 'gate-failed:unknown'],
    });
  });

  test('workflow-runs filters non-gate failures whose jobs are all covered by ignored_checks', () => {
    const jobs = new Map<number, RestRunJob[]>([
      [101, [row('ignored-job', 'completed', 'failure'), row('lint', 'completed', 'success')]],
    ]);
    const out = evaluateGateSource(
      { kind: 'workflow-runs', runs: [row('pr-fast-gate'), suiteRun(101, 10, 'failure', 'CI')], jobs },
      { ...GATE, ignored_checks: ['^ignored-job$'] },
    );
    expect(out).toEqual({ gate_run: { status: 'completed', conclusion: 'success' }, reasons: [] });
  });

  test('newer passing or in-progress gate re-run supersedes older failure only from the same proved producer', () => {
    const check = (id: number, suite: number, conclusion: string | null) => ({
      ...row('pr-fast-gate / gate', conclusion === null ? 'in_progress' : 'completed', conclusion),
      id,
      check_suite: { id: suite },
    });
    const evalBoth = (
      newerConclusion: string | null,
      run1Over: Partial<RestWorkflowRunRow> = {},
      run2Over: Partial<RestWorkflowRunRow> = {},
    ) => {
      const runs = [
        suiteRun(101, 10, 'failure', 'pr-fast-gate', 5, run1Over),
        suiteRun(102, 11, newerConclusion, 'pr-fast-gate', 5, run2Over),
      ];
      const fromChecks = evaluateGateSource(
        { kind: 'check-runs', snapshot: { check_runs: [check(1, 10, 'failure'), check(2, 11, newerConclusion)], check_runs_total_count: 2 }, runs },
        GATE,
      );
      const fromRuns = evaluateGateSource({ kind: 'workflow-runs', runs }, GATE);
      return [fromChecks, fromRuns];
    };

    for (const out of evalBoth('success')) {
      expect(out).toEqual({ gate_run: { status: 'completed', conclusion: 'success' }, reasons: [] });
    }
    for (const out of evalBoth(null)) {
      expect(out).toEqual({ gate_run: { status: 'in_progress', conclusion: null }, reasons: ['gate-pending'] });
    }
    for (const out of evalBoth('success', {}, { workflow_id: 6 })) {
      expect(out).toEqual({ gate_run: { status: 'completed', conclusion: 'failure' }, reasons: ['gate-failed:failure'] });
    }
    const unproved = { event: 'workflow_dispatch', pull_requests: [] };
    for (const out of evalBoth('success', unproved, unproved)) {
      expect(out).toEqual({ gate_run: { status: 'completed', conclusion: 'failure' }, reasons: ['gate-failed:failure'] });
    }
    const uncoveredCancelledRuns = [
      suiteRun(101, 10, 'cancelled', 'pr-fast-gate'),
      suiteRun(102, 11, 'success', 'pr-fast-gate'),
    ];
    expect(evaluateGateSource({ kind: 'workflow-runs', runs: uncoveredCancelledRuns, jobs: new Map() }, GATE)).toEqual({
      gate_run: { status: 'completed', conclusion: 'cancelled' },
      reasons: ['gate-failed:cancelled'],
    });
    expect(
      evaluateGateSource(
        {
          kind: 'check-runs',
          snapshot: { check_runs: [check(1, 10, 'cancelled'), check(2, 11, 'success')], check_runs_total_count: 2 },
          runs: [suiteRun(101, 10, 'cancelled', 'pr-fast-gate'), suiteRun(102, 11, 'cancelled', 'pr-fast-gate')],
        },
        GATE,
      ),
    ).toEqual({ gate_run: { status: 'completed', conclusion: 'cancelled' }, reasons: ['gate-failed:cancelled'] });
  });
});

describe('readGateSource', () => {
  test('primary check-runs skips workflow-runs lookup when all checks are green', () => {
    let runsCalls = 0;
    const source = readGateSource(
      REPO,
      SHA,
      GATE,
      reader({ listWorkflowRunsForSha: () => (runsCalls++, []) }),
    );
    expect(runsCalls).toBe(0);
    expect(source).toEqual({
      kind: 'check-runs',
      snapshot: { check_runs: [row('pr-fast-gate / gate')], check_runs_total_count: 1 },
      runs: undefined,
    });
  });

  test('primary check-runs fetches workflow runs when a gate run is cancelled or a non-gate check fails, degrading cleanly on error', () => {
    const runs = [suiteRun(101, 10, 'cancelled', 'pr-fast-gate')];
    const ok = readGateSource(
      REPO,
      SHA,
      GATE,
      reader({
        listCheckRunsSnapshot: () => ({ check_runs: [row('pr-fast-gate / gate', 'completed', 'cancelled')], check_runs_total_count: 1 }),
        listWorkflowRunsForSha: () => runs,
      }),
    );
    expect(ok).toEqual({
      kind: 'check-runs',
      snapshot: { check_runs: [row('pr-fast-gate / gate', 'completed', 'cancelled')], check_runs_total_count: 1 },
      runs,
    });

    const degraded = readGateSource(
      REPO,
      SHA,
      GATE,
      reader({
        listCheckRunsSnapshot: () => ({ check_runs: [row('pr-fast-gate / gate'), row('unit', 'completed', 'failure')], check_runs_total_count: 2 }),
        listWorkflowRunsForSha: () => { throw new Error('HTTP 502'); },
      }),
    );
    expect(degraded).toMatchObject({ kind: 'check-runs', runs: undefined });
  });

  test('primary check-runs fetches workflow runs for any non-passing completed gate conclusion and skips for neutral/skipped', () => {
    for (const conclusion of ['failure', 'timed_out', 'startup_failure', 'action_required']) {
      const runs = [suiteRun(101, 10, conclusion, 'pr-fast-gate'), suiteRun(102, 11, 'success', 'pr-fast-gate')];
      const source = readGateSource(
        REPO,
        SHA,
        GATE,
        reader({
          listCheckRunsSnapshot: () => ({
            check_runs: [row('pr-fast-gate / gate', 'completed', conclusion), row('pr-fast-gate / gate', 'completed', 'success')],
            check_runs_total_count: 2,
          }),
          listWorkflowRunsForSha: () => runs,
        }),
      );
      expect(source, conclusion).toMatchObject({ kind: 'check-runs', runs });
    }
    for (const conclusion of ['neutral', 'skipped']) {
      let calls = 0;
      const source = readGateSource(
        REPO,
        SHA,
        GATE,
        reader({
          listCheckRunsSnapshot: () => ({ check_runs: [row('pr-fast-gate / gate', 'completed', conclusion)], check_runs_total_count: 1 }),
          listWorkflowRunsForSha: () => (calls++, []),
        }),
      );
      expect(calls, conclusion).toBe(0);
      expect(source, conclusion).toMatchObject({ kind: 'check-runs', runs: undefined });
    }
  });

  test('non-403 check-runs error returns failure without calling fallback', () => {
    let fallbackCalls = 0;
    const source = readGateSource(
      REPO,
      SHA,
      GATE,
      reader({
        listCheckRunsSnapshot: () => { throw new Error('gh: HTTP 500'); },
        listWorkflowRunsForSha: () => (fallbackCalls++, []),
      }),
    );
    expect(fallbackCalls).toBe(0);
    expect(source).toEqual({ error: 'gh: HTTP 500' });
  });

  test('HTTP 403 falls back to workflow runs and fetches jobs for cancelled gate runs and ignored-check failing runs', () => {
    const jobIds: number[] = [];
    const runs: RestWorkflowRunRow[] = [
      suiteRun(101, 10, 'success', 'pr-fast-gate'),
      suiteRun(102, 11, 'cancelled', 'pr-fast-gate'),
      suiteRun(201, 20, 'failure', 'CI'),
      { name: 'no-id', status: 'completed', conclusion: 'failure' },
    ];
    const source = readGateSource(
      REPO,
      SHA,
      { ...GATE, ignored_checks: ['^flaky$'] },
      reader({
        listCheckRunsSnapshot: () => { throw new Error('gh: HTTP 403'); },
        listWorkflowRunsForSha: () => runs,
        listRunJobs: (_repo, id) => {
          jobIds.push(id);
          if (id === 102) throw new Error('HTTP 502');
          return [row('job')];
        },
      }),
    );
    expect(jobIds).toEqual([201, 101, 102]);
    expect(source.kind).toBe('workflow-runs');
    if ('kind' in source && source.kind === 'workflow-runs') {
      expect(source.jobs?.has(201)).toBe(true);
      expect(source.jobs?.has(101)).toBe(true);
      expect(source.jobs?.has(102)).toBe(false);
    }
  });

  test('HTTP 403 returns failure when the workflow-runs fallback itself fails', () => {
    const source = readGateSource(
      REPO,
      SHA,
      GATE,
      reader({
        listCheckRunsSnapshot: () => { throw new Error('gh: HTTP 403'); },
        listWorkflowRunsForSha: () => { throw new Error('gh: HTTP 503'); },
      }),
    );
    expect(source).toEqual({ error: 'gh: HTTP 503' });
  });

  test('pr-readiness.ts re-exports the exact same gate-source helpers', () => {
    expect(prReadinessModule.evaluateGateSource).toBe(evaluateGateSource);
    expect(prReadinessModule.readGateSource).toBe(readGateSource);
  });
});
