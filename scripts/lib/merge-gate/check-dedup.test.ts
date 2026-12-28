import { describe, expect, test } from 'bun:test';
import type { RestWorkflowRunRow } from '../forge-adapter/github-rest.ts';
import type { ForgeCheck } from '../forge-adapter/types.ts';
import * as ciVerdictModule from './ci-verdict.ts';
import { PASSING, gateCheck, withoutCancelledDuplicates, withoutSupersededRuns } from './check-dedup.ts';

describe('check-dedup', () => {
  const PRODUCER = 'actions:1:pull_request:feat:7:main';
  const PUSH_PRODUCER = 'actions:5:push:main';
  const T1 = '2026-11-20T11:29:49Z';
  const T2 = '2026-11-20T11:45:34Z';

  const check = (overrides: Partial<ForgeCheck> = {}): ForgeCheck => ({
    name: 'pr-lint',
    status: 'COMPLETED',
    conclusion: 'SUCCESS',
    producer: PRODUCER,
    suiteId: 11,
    runId: 1,
    startedAt: T1,
    ...overrides,
  });

  const prWorkflowRun = (suiteId: number, conclusion: string, workflowId = 5): RestWorkflowRunRow => ({
    check_suite_id: suiteId,
    workflow_id: workflowId,
    event: 'pull_request',
    head_branch: 'feat',
    pull_requests: [{ number: 7, base: { ref: 'main' } }],
    conclusion,
  });

  test('PASSING contains SUCCESS, NEUTRAL, and SKIPPED only', () => {
    expect([...PASSING].sort()).toEqual(['NEUTRAL', 'SKIPPED', 'SUCCESS']);
  });

  test('gateCheck matches exact workflow names and workflow / job prefixes only', () => {
    const isGate = gateCheck(['owner-gate', 'release-gate']);
    expect(isGate('owner-gate')).toBe(true);
    expect(isGate('owner-gate / approve')).toBe(true);
    expect(isGate('release-gate / check (1)')).toBe(true);
    expect(isGate('owner-gate-extra / approve')).toBe(false);
    expect(isGate('other / owner-gate')).toBe(false);
    expect(gateCheck([])('owner-gate')).toBe(false);
  });

  describe('withoutSupersededRuns', () => {
    test('drops older non-passing PR runs superseded by a newer suite and run id, preserving input order', () => {
      const olderFail = check({ conclusion: 'FAILURE', suiteId: 11, runId: 1, startedAt: T1 });
      const sibling = check({ name: 'unit', conclusion: 'FAILURE', suiteId: 11, runId: 2, startedAt: T1 });
      const newerPass = check({ conclusion: 'SUCCESS', suiteId: 12, runId: 3, startedAt: T2 });
      expect(withoutSupersededRuns([olderFail, sibling, newerPass])).toEqual([sibling, newerPass]);
      expect(withoutSupersededRuns([newerPass, olderFail])).toEqual([newerPass]);
    });

    test('allows an in-progress or queued newer run to replace an older failure, but never NEUTRAL/SKIPPED/CANCELLED', () => {
      const olderFail = check({ conclusion: 'FAILURE', suiteId: 11, runId: 1, startedAt: T1 });
      const queued = check({ status: 'QUEUED', conclusion: null, suiteId: 12, runId: 2, startedAt: '0001-01-01T00:00:00Z' });
      expect(withoutSupersededRuns([olderFail, queued])).toEqual([queued]);

      for (const conclusion of ['NEUTRAL', 'SKIPPED', 'CANCELLED'] as const) {
        const nonExec = check({ conclusion, suiteId: 12, runId: 2, startedAt: T2 });
        expect(withoutSupersededRuns([olderFail, nonExec])).toEqual([olderFail, nonExec]);
      }
    });

    test('vetoes replacement when both start times are usable and the higher-id run started earlier', () => {
      const older = check({ conclusion: 'FAILURE', suiteId: 11, runId: 1, startedAt: T2 });
      const newer = check({ conclusion: 'SUCCESS', suiteId: 12, runId: 2, startedAt: T1 });
      expect(withoutSupersededRuns([older, newer])).toEqual([older, newer]);

      const tied = check({ conclusion: 'SUCCESS', suiteId: 12, runId: 2, startedAt: T2 });
      expect(withoutSupersededRuns([older, tied])).toEqual([tied]);

      const unusableStart = check({ conclusion: 'SUCCESS', suiteId: 12, runId: 2, startedAt: '1970-01-01T00:00:00Z' });
      expect(withoutSupersededRuns([older, unusableStart])).toEqual([unusableStart]);
    });

    test('for tip push producers, replaces only CANCELLED and never FAILURE', () => {
      const cancelled = check({ producer: PUSH_PRODUCER, conclusion: 'CANCELLED', suiteId: 11, runId: 1 });
      const failed = check({ producer: PUSH_PRODUCER, conclusion: 'FAILURE', suiteId: 11, runId: 1 });
      const passed = check({ producer: PUSH_PRODUCER, conclusion: 'SUCCESS', suiteId: 12, runId: 2, startedAt: T2 });
      expect(withoutSupersededRuns([cancelled, passed])).toEqual([passed]);
      expect(withoutSupersededRuns([failed, passed])).toEqual([failed, passed]);
    });

    test('keeps runs missing producer, suiteId, or runId, or sharing a suiteId', () => {
      const noProducer = check({ conclusion: 'FAILURE', producer: undefined });
      const sameSuite = check({ conclusion: 'FAILURE', suiteId: 12, runId: 1 });
      const newer = check({ conclusion: 'SUCCESS', suiteId: 12, runId: 2, startedAt: T2 });
      expect(withoutSupersededRuns([noProducer, newer])).toEqual([noProducer, newer]);
      expect(withoutSupersededRuns([sameSuite, newer])).toEqual([sameSuite, newer]);
    });
  });

  describe('withoutCancelledDuplicates', () => {
    const PRODUCER_5 = 'actions:5:pull_request:feat:7:main';

    test('drops CANCELLED duplicate in either id order when the producer has a successful workflow run and matching check', () => {
      const passed = check({ producer: PRODUCER_5, suiteId: 1, runId: 1, conclusion: 'SUCCESS' });
      const cancelled = check({ producer: PRODUCER_5, suiteId: 2, runId: 2, conclusion: 'CANCELLED' });
      const runs = [prWorkflowRun(1, 'success'), prWorkflowRun(2, 'cancelled')];
      expect(withoutCancelledDuplicates([passed, cancelled], runs)).toEqual([passed]);
      expect(withoutCancelledDuplicates([cancelled, passed], runs)).toEqual([passed]);
    });

    test('drops unexpanded cancelled job names when expanded jobs succeeded, unless sameJob or skipped sibling blocks it', () => {
      const runs = [prWorkflowRun(1, 'success'), prWorkflowRun(2, 'cancelled')];
      const expanded = check({ producer: PRODUCER_5, name: 'ci / test (ubuntu)', suiteId: 1, runId: 1, conclusion: 'SUCCESS' });
      const rawExpr = check({ producer: PRODUCER_5, name: '${{ matrix.job }}', suiteId: 2, runId: 2, conclusion: 'CANCELLED' });
      const matrixBase = check({ producer: PRODUCER_5, name: 'ci / test', suiteId: 2, runId: 3, conclusion: 'CANCELLED' });
      const callBase = check({ producer: PRODUCER_5, name: 'ci', suiteId: 2, runId: 4, conclusion: 'CANCELLED' });
      const exprRef = check({ producer: PRODUCER_5, name: "true && 'ci / test (ubuntu)'", suiteId: 2, runId: 5, conclusion: 'CANCELLED' });

      expect(withoutCancelledDuplicates([expanded, rawExpr, matrixBase, callBase, exprRef], runs)).toEqual([expanded]);

      // sameJob requires an exact-name SUCCESS, so matrixBase stays.
      expect(withoutCancelledDuplicates([expanded, matrixBase], runs, (name) => name === 'ci / test')).toEqual([expanded, matrixBase]);
    });

    const JOB = 'needs-owner (trust)';
    const job = (suiteId: number, runId: number, conclusion: 'SKIPPED' | 'CANCELLED') =>
      check({ producer: PRODUCER_5, name: JOB, suiteId, runId, conclusion });
    const rerunnable = [prWorkflowRun(1, 'success'), prWorkflowRun(2, 'cancelled'), prWorkflowRun(3, 'success')];

    test('a later skip clears a CANCELLED job only for a listed name that is not a sameJob name', () => {
      const cancelled = job(2, 2, 'CANCELLED');
      const skipped = job(3, 3, 'SKIPPED');
      expect(withoutCancelledDuplicates([skipped, cancelled], rerunnable, undefined, [JOB])).toEqual([skipped]);
      // Unlisted: a mid-run cancel followed by a newer event that skips the job stays red.
      expect(withoutCancelledDuplicates([skipped, cancelled], rerunnable)).toEqual([skipped, cancelled]);
      expect(withoutCancelledDuplicates([skipped, cancelled], rerunnable, undefined, ['other'])).toEqual([skipped, cancelled]);
      expect(withoutCancelledDuplicates([skipped, cancelled], rerunnable, () => true, [JOB])).toEqual([skipped, cancelled]);
    });

    test('keeps a listed CANCELLED job when the skip is not later in both suite and run id', () => {
      const cancelled = job(2, 2, 'CANCELLED');
      // A re-run of an older suite mints a higher run id; a newer suite can hold a lower one.
      for (const skipped of [job(1, 1, 'SKIPPED'), job(1, 3, 'SKIPPED'), job(3, 1, 'SKIPPED')]) {
        expect(withoutCancelledDuplicates([skipped, cancelled], rerunnable, undefined, [JOB])).toEqual([skipped, cancelled]);
      }
    });

    test('keeps a listed CANCELLED job when the run that skipped it did not succeed or belongs to another producer', () => {
      const cancelled = job(2, 2, 'CANCELLED');
      const skipped = job(3, 3, 'SKIPPED');
      const notPassed = [prWorkflowRun(2, 'cancelled'), prWorkflowRun(3, 'skipped')];
      expect(withoutCancelledDuplicates([skipped, cancelled], notPassed, undefined, [JOB])).toEqual([skipped, cancelled]);
      const other = { ...skipped, producer: 'actions:6:pull_request:feat:7:main' };
      const otherRuns = [prWorkflowRun(2, 'cancelled'), prWorkflowRun(3, 'success', 6)];
      expect(withoutCancelledDuplicates([other, cancelled], otherRuns, undefined, [JOB])).toEqual([other, cancelled]);
    });

    test('an older skip of a name never falls through to unexpanded-name matching', () => {
      const runs = [prWorkflowRun(1, 'success'), prWorkflowRun(2, 'cancelled')];
      const expanded = check({ producer: PRODUCER_5, name: 'ci / test (ubuntu)', suiteId: 1, runId: 1, conclusion: 'SUCCESS' });
      const skipped = check({ producer: PRODUCER_5, name: 'ci / test', suiteId: 1, runId: 2, conclusion: 'SKIPPED' });
      const matrixBase = check({ producer: PRODUCER_5, name: 'ci / test', suiteId: 2, runId: 3, conclusion: 'CANCELLED' });
      for (const listed of [[], ['ci / test']]) {
        expect(withoutCancelledDuplicates([expanded, skipped, matrixBase], runs, undefined, listed)).toEqual([expanded, skipped, matrixBase]);
      }
    });

    test('#3507 keeps cancelled ${{ expression checks when the producer successful run had only SKIPPED checks (ran is empty)', () => {
      const runs = [prWorkflowRun(1, 'success'), prWorkflowRun(2, 'cancelled')];
      const skipped = check({ producer: PRODUCER_5, name: 'ci / test (ubuntu)', suiteId: 1, runId: 1, conclusion: 'SKIPPED' });
      const rawExpr = check({ producer: PRODUCER_5, name: '${{ matrix.job }}', suiteId: 2, runId: 2, conclusion: 'CANCELLED' });

      expect(withoutCancelledDuplicates([skipped, rawExpr], runs)).toEqual([skipped, rawExpr]);
      expect(withoutCancelledDuplicates([rawExpr], runs)).toEqual([rawExpr]);

      // Regression guard: once at least one check of that producer succeeded, the unexpanded ${{ check is dropped.
      const succeeded = check({ producer: PRODUCER_5, name: 'ci / test (ubuntu)', suiteId: 1, runId: 3, conclusion: 'SUCCESS' });
      expect(withoutCancelledDuplicates([succeeded, rawExpr], runs)).toEqual([succeeded]);
    });

    test('#3507 ignores SUCCESS checks from cancelled suites when evaluating whether a succeeded suite proved the job ran', () => {
      const runs = [prWorkflowRun(11, 'cancelled'), prWorkflowRun(12, 'success')];
      const cancelledSuiteSuccess = check({ producer: PRODUCER_5, name: 'setup', suiteId: 11, runId: 1, conclusion: 'SUCCESS' });
      const rawExpr = check({ producer: PRODUCER_5, name: '${{ matrix.job }}', suiteId: 11, runId: 2, conclusion: 'CANCELLED' });
      const skippedInSuccessSuite = check({ producer: PRODUCER_5, name: 'ci / test (ubuntu)', suiteId: 12, runId: 3, conclusion: 'SKIPPED' });

      expect(withoutCancelledDuplicates([cancelledSuiteSuccess, rawExpr, skippedInSuccessSuite], runs)).toEqual([
        cancelledSuiteSuccess,
        rawExpr,
        skippedInSuccessSuite,
      ]);
    });

    test('leaves FAILURE checks, unproved producers, and producers without a succeeded run untouched', () => {
      const runs = [prWorkflowRun(1, 'failure'), prWorkflowRun(2, 'cancelled')];
      const passed = check({ producer: PRODUCER_5, suiteId: 1, runId: 1, conclusion: 'SUCCESS' });
      const cancelled = check({ producer: PRODUCER_5, suiteId: 2, runId: 2, conclusion: 'CANCELLED' });
      expect(withoutCancelledDuplicates([passed, cancelled], runs)).toEqual([passed, cancelled]);

      const failed = check({ producer: PRODUCER_5, suiteId: 2, runId: 2, conclusion: 'FAILURE' });
      expect(withoutCancelledDuplicates([passed, failed], [prWorkflowRun(1, 'success'), prWorkflowRun(2, 'failure')])).toEqual([passed, failed]);

      const unproved = check({ producer: undefined, suiteId: 2, runId: 2, conclusion: 'CANCELLED' });
      expect(withoutCancelledDuplicates([passed, unproved], [prWorkflowRun(1, 'success'), prWorkflowRun(2, 'cancelled')])).toEqual([passed, unproved]);
    });
  });

  test('re-export parity with ci-verdict.ts', () => {
    expect(ciVerdictModule.PASSING).toBe(PASSING);
    expect(ciVerdictModule.gateCheck).toBe(gateCheck);
    expect(ciVerdictModule.withoutSupersededRuns).toBe(withoutSupersededRuns);
    expect(ciVerdictModule.withoutCancelledDuplicates).toBe(withoutCancelledDuplicates);
  });
});
