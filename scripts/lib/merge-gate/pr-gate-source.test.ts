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
    const check = (id: number, suite: number, conclusion: string | null, name = 'pr-fast-gate / gate') => ({
      ...row(name, conclusion === null ? 'in_progress' : 'completed', conclusion),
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
      const jobs = new Map<number, RestRunJob[]>([
        [101, [row('gate', 'completed', 'failure')]],
        [102, [row('gate', newerConclusion === null ? 'in_progress' : 'completed', newerConclusion)]],
      ]);
      const fromChecks = evaluateGateSource(
        {
          kind: 'check-runs',
          snapshot: {
            check_runs: [
              { ...check(1, 10, 'failure'), ...(run1Over.run_started_at ? { started_at: run1Over.run_started_at } : {}) },
              { ...check(2, 11, newerConclusion), ...(run2Over.run_started_at ? { started_at: run2Over.run_started_at } : {}) },
            ],
            check_runs_total_count: 2,
          },
          runs,
        },
        GATE,
      );
      const fromRuns = evaluateGateSource({ kind: 'workflow-runs', runs, jobs }, GATE);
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
    for (const out of evalBoth('success', { run_started_at: '2026-12-01T10:05:00Z' }, { run_started_at: '2026-12-01T10:01:00Z' })) {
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

  test('workflow-runs fallback supersedes a failed gate run only when every failed job actually ran and passed (or is running)', () => {
    const check = (id: number, suite: number, name: string, conclusion: string | null, status = conclusion === null ? 'in_progress' : 'completed') => ({
      ...row(`pr-fast-gate / ${name}`, status, conclusion),
      id,
      check_suite: { id: suite },
    });
    const evalPair = (
      olderJobs: RestRunJob[],
      newerJobs: RestRunJob[],
      {
        olderConclusion = 'failure',
        newerConclusion = 'success' as string | null,
        newerStatus = newerConclusion === null ? 'in_progress' : 'completed',
        newestFirst = false,
      } = {},
    ) => {
      const r1 = suiteRun(101, 10, olderConclusion, 'pr-fast-gate');
      const r2 = suiteRun(102, 11, newerConclusion, 'pr-fast-gate', 5, { status: newerStatus });
      const runs = newestFirst ? [r2, r1] : [r1, r2];
      const checkRuns = [
        ...olderJobs.map((j, i) => check(i + 1, 10, j.name, j.conclusion, j.status)),
        ...newerJobs.map((j, i) => check(i + 10, 11, j.name, j.conclusion, j.status)),
      ];
      const jobs = new Map<number, RestRunJob[]>([
        [101, olderJobs],
        [102, newerJobs],
      ]);
      const fromChecks = evaluateGateSource(
        { kind: 'check-runs', snapshot: { check_runs: newestFirst ? [...checkRuns].reverse() : checkRuns, check_runs_total_count: checkRuns.length }, runs },
        GATE,
      );
      const fromRuns = evaluateGateSource({ kind: 'workflow-runs', runs, jobs }, GATE);
      return { fromChecks, fromRuns };
    };

    // Newer success run whose gate job was skipped MUST NOT supersede an older failed gate job.
    for (const newestFirst of [false, true]) {
      const skippedGate = evalPair(
        [row('gate', 'completed', 'failure'), row('labels', 'completed', 'success')],
        [row('gate', 'completed', 'skipped'), row('labels', 'completed', 'success')],
        { newestFirst },
      );
      expect(skippedGate.fromChecks, `check-runs newestFirst=${newestFirst}`).toEqual({
        gate_run: { status: 'completed', conclusion: 'failure' },
        reasons: ['gate-failed:failure'],
      });
      expect(skippedGate.fromRuns, `workflow-runs newestFirst=${newestFirst}`).toEqual(skippedGate.fromChecks);
    }

    // Newer success run whose gate job actually passed supersedes the older failed gate job.
    for (const newestFirst of [false, true]) {
      const passedGate = evalPair(
        [row('gate', 'completed', 'failure'), row('labels', 'completed', 'success')],
        [row('gate', 'completed', 'success'), row('labels', 'completed', 'success')],
        { newestFirst },
      );
      expect(passedGate.fromChecks).toEqual({ gate_run: { status: 'completed', conclusion: 'success' }, reasons: [] });
      expect(passedGate.fromRuns).toEqual(passedGate.fromChecks);
    }

    // Neutral gate job does not supersede a failed gate job (matching withoutSupersededRuns).
    const neutralGate = evalPair(
      [row('gate', 'completed', 'failure'), row('labels', 'completed', 'success')],
      [row('gate', 'completed', 'neutral'), row('labels', 'completed', 'success')],
    );
    expect(neutralGate.fromChecks).toEqual({ gate_run: { status: 'completed', conclusion: 'failure' }, reasons: ['gate-failed:failure'] });
    expect(neutralGate.fromRuns).toEqual(neutralGate.fromChecks);

    // Multi-job gate workflow: every failed or fail-fast-cancelled job must be covered.
    const partialCover = evalPair(
      [row('gate', 'completed', 'failure'), row('e2e', 'completed', 'failure')],
      [row('gate', 'completed', 'success'), row('e2e', 'completed', 'skipped')],
    );
    expect(partialCover.fromChecks.reasons).toEqual(['gate-failed:failure']);
    expect(partialCover.fromRuns).toEqual(partialCover.fromChecks);

    const missingJob = evalPair(
      [row('gate', 'completed', 'failure'), row('e2e', 'completed', 'failure')],
      [row('gate', 'completed', 'success')],
    );
    expect(missingJob.fromChecks.reasons).toEqual(['gate-failed:failure']);
    expect(missingJob.fromRuns).toEqual(missingJob.fromChecks);

    const failFastUncovered = evalPair(
      [row('gate', 'completed', 'failure'), row('e2e', 'completed', 'cancelled')],
      [row('gate', 'completed', 'success'), row('e2e', 'completed', 'skipped')],
    );
    expect(failFastUncovered.fromRuns).toEqual({ gate_run: { status: 'completed', conclusion: 'failure' }, reasons: ['gate-failed:failure'] });

    const failFastCovered = evalPair(
      [row('gate', 'completed', 'failure'), row('e2e', 'completed', 'cancelled')],
      [row('gate', 'completed', 'success'), row('e2e', 'completed', 'success')],
    );
    expect(failFastCovered.fromChecks).toEqual({ gate_run: { status: 'completed', conclusion: 'success' }, reasons: [] });
    expect(failFastCovered.fromRuns).toEqual(failFastCovered.fromChecks);

    // Newer run still queued (no jobs created yet) or in_progress stays gate-pending.
    const queuedRun = evalPair(
      [row('gate', 'completed', 'failure')],
      [],
      { newerConclusion: null, newerStatus: 'queued' },
    );
    expect(queuedRun.fromRuns).toEqual({ gate_run: { status: 'queued', conclusion: null }, reasons: ['gate-pending'] });

    // Failed run with no recorded jobs (e.g. startup_failure) is superseded only when the newer run actually executed all its jobs.
    const startupSkipped = evalPair(
      [],
      [row('gate', 'completed', 'skipped'), row('labels', 'completed', 'success')],
      { olderConclusion: 'startup_failure' },
    );
    expect(startupSkipped.fromRuns).toEqual({
      gate_run: { status: 'completed', conclusion: 'startup_failure' },
      reasons: ['gate-failed:startup_failure'],
    });
    const startupEmptyNewer = evalPair([], [], { olderConclusion: 'startup_failure' });
    expect(startupEmptyNewer.fromRuns).toEqual({
      gate_run: { status: 'completed', conclusion: 'startup_failure' },
      reasons: ['gate-failed:startup_failure'],
    });
    const startupPassed = evalPair(
      [],
      [row('gate', 'completed', 'success'), row('labels', 'completed', 'success')],
      { olderConclusion: 'startup_failure' },
    );
    expect(startupPassed.fromRuns).toEqual({ gate_run: { status: 'completed', conclusion: 'success' }, reasons: [] });

    // Unreadable / missing jobs on either run fail closed.
    const runs = [suiteRun(101, 10, 'failure', 'pr-fast-gate'), suiteRun(102, 11, 'success', 'pr-fast-gate')];
    const failClosed = { gate_run: { status: 'completed', conclusion: 'failure' }, reasons: ['gate-failed:failure'] };
    expect(evaluateGateSource({ kind: 'workflow-runs', runs }, GATE)).toEqual(failClosed);
    expect(evaluateGateSource({ kind: 'workflow-runs', runs, jobs: new Map([[102, [row('gate', 'completed', 'success')]]]) }, GATE)).toEqual(failClosed);
    expect(evaluateGateSource({ kind: 'workflow-runs', runs, jobs: new Map([[101, [row('gate', 'completed', 'failure')]]]) }, GATE)).toEqual(failClosed);
  });

  test('workflow-runs fallback stays fail-closed on a needs-chain failure whose downstream gate job stays skipped', () => {
    const check = (id: number, suite: number, name: string, conclusion: string) => ({
      ...row(`pr-fast-gate / ${name}`, 'completed', conclusion),
      id,
      check_suite: { id: suite },
    });
    const evalChain = (entries: Array<{ id: number; suite: number; conclusion: string; jobs: RestRunJob[] }>, newestFirst: boolean) => {
      const ordered = newestFirst ? [...entries].reverse() : entries;
      const runs = ordered.map((e) => suiteRun(e.id, e.suite, e.conclusion, 'pr-fast-gate'));
      const jobs = new Map<number, RestRunJob[]>(entries.map((e) => [e.id, e.jobs]));
      const checkRuns = ordered.flatMap((e) => e.jobs.map((j, jIdx) => check(e.id * 10 + jIdx, e.suite, j.name, j.conclusion ?? 'failure')));
      return {
        fromChecks: evaluateGateSource(
          { kind: 'check-runs', snapshot: { check_runs: checkRuns, check_runs_total_count: checkRuns.length }, runs },
          GATE,
        ),
        fromRuns: evaluateGateSource({ kind: 'workflow-runs', runs, jobs }, GATE),
      };
    };

    const failedOut = { gate_run: { status: 'completed', conclusion: 'failure' }, reasons: ['gate-failed:failure'] };
    const skippedOut = { gate_run: { status: 'completed', conclusion: 'skipped' }, reasons: ['gate-pending'] };

    for (const newestFirst of [false, true]) {
      const needsChainStillSkipped = evalChain(
        [
          { id: 101, suite: 10, conclusion: 'failure', jobs: [row('setup', 'completed', 'failure'), row('gate', 'completed', 'skipped')] },
          { id: 102, suite: 11, conclusion: 'success', jobs: [row('setup', 'completed', 'success'), row('gate', 'completed', 'skipped')] },
        ],
        newestFirst,
      );
      expect(needsChainStillSkipped.fromChecks, `repro-a checks newestFirst=${newestFirst}`).toEqual(skippedOut);
      expect(needsChainStillSkipped.fromRuns, `repro-a runs newestFirst=${newestFirst}`).toEqual(failedOut);
    }
  });

  test('workflow-runs fallback stays fail-closed when a newer success run introduces a skipped gate job', () => {
    const check = (id: number, suite: number, name: string, conclusion: string) => ({
      ...row(`pr-fast-gate / ${name}`, 'completed', conclusion),
      id,
      check_suite: { id: suite },
    });
    const failedOut = { gate_run: { status: 'completed', conclusion: 'failure' }, reasons: ['gate-failed:failure'] };
    const skippedOut = { gate_run: { status: 'completed', conclusion: 'skipped' }, reasons: ['gate-pending'] };

    for (const newestFirst of [false, true]) {
      const entries = [
        { id: 101, suite: 10, conclusion: 'failure', jobs: [row('setup', 'completed', 'failure')] },
        { id: 102, suite: 11, conclusion: 'success', jobs: [row('setup', 'completed', 'success'), row('gate', 'completed', 'skipped')] },
      ];
      const ordered = newestFirst ? [...entries].reverse() : entries;
      const runs = ordered.map((e) => suiteRun(e.id, e.suite, e.conclusion, 'pr-fast-gate'));
      const jobs = new Map<number, RestRunJob[]>(entries.map((e) => [e.id, e.jobs]));
      const checkRuns = ordered.flatMap((e) => e.jobs.map((j, jIdx) => check(e.id * 10 + jIdx, e.suite, j.name, j.conclusion ?? 'failure')));
      expect(
        evaluateGateSource({ kind: 'check-runs', snapshot: { check_runs: checkRuns, check_runs_total_count: checkRuns.length }, runs }, GATE),
        `repro-b checks newestFirst=${newestFirst}`,
      ).toEqual(skippedOut);
      expect(evaluateGateSource({ kind: 'workflow-runs', runs, jobs }, GATE), `repro-b runs newestFirst=${newestFirst}`).toEqual(failedOut);
    }
  });

  test('workflow-runs fallback stays fail-closed in a 3-run chain when the latest success run skips a gate job', () => {
    const check = (id: number, suite: number, name: string, conclusion: string) => ({
      ...row(`pr-fast-gate / ${name}`, 'completed', conclusion),
      id,
      check_suite: { id: suite },
    });
    const failedOut = { gate_run: { status: 'completed', conclusion: 'failure' }, reasons: ['gate-failed:failure'] };
    const skippedOut = { gate_run: { status: 'completed', conclusion: 'skipped' }, reasons: ['gate-pending'] };

    for (const newestFirst of [false, true]) {
      const entries = [
        { id: 101, suite: 10, conclusion: 'failure', jobs: [row('gate', 'completed', 'failure'), row('e2e', 'completed', 'success')] },
        { id: 102, suite: 11, conclusion: 'failure', jobs: [row('gate', 'completed', 'success'), row('e2e', 'completed', 'failure')] },
        { id: 103, suite: 12, conclusion: 'success', jobs: [row('gate', 'completed', 'skipped'), row('e2e', 'completed', 'success')] },
      ];
      const ordered = newestFirst ? [...entries].reverse() : entries;
      const runs = ordered.map((e) => suiteRun(e.id, e.suite, e.conclusion, 'pr-fast-gate'));
      const jobs = new Map<number, RestRunJob[]>(entries.map((e) => [e.id, e.jobs]));
      const checkRuns = ordered.flatMap((e) => e.jobs.map((j, jIdx) => check(e.id * 10 + jIdx, e.suite, j.name, j.conclusion ?? 'failure')));
      expect(
        evaluateGateSource({ kind: 'check-runs', snapshot: { check_runs: checkRuns, check_runs_total_count: checkRuns.length }, runs }, GATE),
        `repro-c checks newestFirst=${newestFirst}`,
      ).toEqual(skippedOut);
      expect(evaluateGateSource({ kind: 'workflow-runs', runs, jobs }, GATE), `repro-c runs newestFirst=${newestFirst}`).toEqual(failedOut);
    }
  });

  test('workflow-runs fallback stays fail-closed if a skipped downstream job vanishes on re-run, and passes when it runs and succeeds', () => {
    const failedOut = { gate_run: { status: 'completed', conclusion: 'failure' }, reasons: ['gate-failed:failure'] };

    for (const newestFirst of [false, true]) {
      const baseRuns = [suiteRun(101, 10, 'failure', 'pr-fast-gate'), suiteRun(102, 11, 'success', 'pr-fast-gate')];
      const runs = newestFirst ? [...baseRuns].reverse() : baseRuns;

      const missingDownstream = new Map<number, RestRunJob[]>([
        [101, [row('setup', 'completed', 'failure'), row('gate', 'completed', 'skipped')]],
        [102, [row('setup', 'completed', 'success')]],
      ]);
      expect(evaluateGateSource({ kind: 'workflow-runs', runs, jobs: missingDownstream }, GATE), `missing newestFirst=${newestFirst}`).toEqual(failedOut);

      const legitimate = new Map<number, RestRunJob[]>([
        [101, [row('setup', 'completed', 'failure'), row('gate', 'completed', 'skipped')]],
        [102, [row('setup', 'completed', 'success'), row('gate', 'completed', 'success')]],
      ]);
      expect(evaluateGateSource({ kind: 'workflow-runs', runs, jobs: legitimate }, GATE), `legitimate newestFirst=${newestFirst}`).toEqual({
        gate_run: { status: 'completed', conclusion: 'success' },
        reasons: [],
      });
    }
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

  test('HTTP 403 falls back to workflow runs and fetches jobs for non-passing gate runs and ignored-check failing runs', () => {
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

    // Also fetches jobs when a gate run failed (not only cancelled), and skips when all gate runs are passing/skipped.
    for (const conclusion of ['failure', 'timed_out', 'startup_failure']) {
      const ids: number[] = [];
      const failedRuns = [
        suiteRun(101, 10, conclusion, 'pr-fast-gate'),
        suiteRun(102, 11, 'success', 'pr-fast-gate'),
        suiteRun(301, 30, 'success', 'other-workflow'),
      ];
      const out = readGateSource(
        REPO,
        SHA,
        GATE,
        reader({
          listCheckRunsSnapshot: () => { throw new Error('gh: HTTP 403'); },
          listWorkflowRunsForSha: () => failedRuns,
          listRunJobs: (_repo, id) => (ids.push(id), [row('gate')]),
        }),
      );
      expect(ids, conclusion).toEqual([101, 102]);
      expect(out.kind, conclusion).toBe('workflow-runs');
    }
    for (const conclusion of ['success', 'neutral', 'skipped']) {
      const ids: number[] = [];
      readGateSource(
        REPO,
        SHA,
        GATE,
        reader({
          listCheckRunsSnapshot: () => { throw new Error('gh: HTTP 403'); },
          listWorkflowRunsForSha: () => [suiteRun(101, 10, conclusion, 'pr-fast-gate')],
          listRunJobs: (_repo, id) => (ids.push(id), [row('gate')]),
        }),
      );
      expect(ids, conclusion).toEqual([]);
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
