import { describe, expect, test } from 'bun:test';
import { MAX_TRANSIENT_RERUNS, MAX_UNCONFIRMED_RERUNS, type TrainPr } from './merge-train-schema.ts';
import {
  applyMergeExit,
  applyUnconfirmedAttempt,
  classifyPr,
  nextReady,
  releaseExpiredBlock,
  releaseForNewHead,
} from './merge-train-transitions.ts';
import type { PrReadiness } from './pr-readiness.ts';

const NOW = new Date('2026-12-03T12:00:00.000Z');
const SHA = 'a'.repeat(40);
const minutesAgo = (m: number): string => new Date(NOW.getTime() - m * 60_000).toISOString();

const readiness = (over: Partial<PrReadiness> = {}): PrReadiness => ({
  pr: 10,
  head_sha: SHA,
  base_ref: 'main',
  gate_run: { status: 'completed', conclusion: 'success' },
  labels: [],
  mergeable: true,
  owner_approved_fresh: null,
  blocking_reasons: [],
  ...over,
});

const entry = (over: Partial<TrainPr> = {}): TrainPr => ({
  pr: 10,
  status: 'queued',
  first_seen_at: minutesAgo(60),
  gate_absent_since: null,
  gate_timeout_reruns: 0,
  rebases: 0,
  transient_reruns: 0,
  unconfirmed_attempts: 0,
  expiring_block_since: null,
  last_class: null,
  last_reason: null,
  merging_head: SHA,
  merged_at: null,
  ...over,
});

const ctx = { gated: false, now: NOW, stuckAfterMinutes: 20, targetBranch: 'main' };

describe('merge-train-transitions classifyPr precedence & edge cases', () => {
  test('neutral gate conclusion is ready; null conclusion blocks as gate-unknown', () => {
    expect(classifyPr(readiness({ gate_run: { status: 'completed', conclusion: 'neutral' } }), { gate_absent_since: null }, ctx)).toEqual({
      class: 'ready',
      reason: 'gate passed',
      gate_absent_since: null,
    });
    expect(classifyPr(readiness({ gate_run: { status: 'completed', conclusion: null } }), { gate_absent_since: null }, ctx)).toEqual({
      class: 'blocked',
      reason: 'gate-unknown',
      gate_absent_since: null,
    });
  });

  test('preconditions take precedence in order: pr-not-open > mergeable > needs-chef > base > draft', () => {
    expect(classifyPr(readiness({ blocking_reasons: ['pr-not-open', 'draft'], mergeable: false, labels: ['needs-chef'] }), { gate_absent_since: null }, ctx)).toMatchObject({
      class: 'blocked',
      reason: 'pr-not-open',
    });
    expect(classifyPr(readiness({ blocking_reasons: ['checks-failed:lint', 'checks-pending'], mergeable: null }), { gate_absent_since: null }, ctx)).toMatchObject({
      class: 'blocked',
      reason: 'checks-failed:lint',
    });
  });

  test('blocks a stale owner approval when only the approved label is present (gated: false)', () => {
    expect(
      classifyPr(
        readiness({ labels: ['owner-approved'], owner_approved_fresh: false, blocking_reasons: ['owner-approval-stale'] }),
        { gate_absent_since: null },
        { ...ctx, gated: false },
      ),
    ).toEqual({
      class: 'blocked',
      reason: 'owner-approval-stale',
      gate_absent_since: null,
    });
  });

  test.each(['owner-approval-stale', 'owner-approval-missing', 'owner-approval-unreadable'])(
    'blocks %s regardless of labels or gated state',
    (reason) => {
      for (const [labels, gated] of [
        [[], false],
        [['owner-approved'], false],
        [['needs-owner'], true],
      ] as const) {
        expect(
          classifyPr(
            readiness({ labels: [...labels], owner_approved_fresh: false, blocking_reasons: [reason] }),
            { gate_absent_since: null },
            { ...ctx, gated },
          ),
        ).toEqual({
          class: 'blocked',
          reason,
          gate_absent_since: null,
        });
      }
    },
  );

  test('preserves owner-approval-not-fresh when gated without a blocking reason and allows fresh approved label', () => {
    expect(
      classifyPr(readiness({ labels: ['needs-owner'], owner_approved_fresh: false, blocking_reasons: [] }), { gate_absent_since: null }, { ...ctx, gated: true }),
    ).toEqual({
      class: 'blocked',
      reason: 'owner-approval-not-fresh',
      gate_absent_since: null,
    });
    expect(
      classifyPr(readiness({ labels: ['owner-approved'], owner_approved_fresh: true, blocking_reasons: [] }), { gate_absent_since: null }, { ...ctx, gated: false }),
    ).toEqual({
      class: 'ready',
      reason: 'gate passed',
      gate_absent_since: null,
    });
  });
});

describe('merge-train-transitions retry & release helpers', () => {
  test('releaseExpiredBlock only re-queues blocked entries once the window has elapsed', () => {
    const nonExpiring = entry({ status: 'blocked', expiring_block_since: null });
    expect(releaseExpiredBlock(nonExpiring, NOW, 20)).toBe(nonExpiring);

    const fresh = entry({ status: 'blocked', expiring_block_since: minutesAgo(19), transient_reruns: 3 });
    expect(releaseExpiredBlock(fresh, NOW, 20)).toBe(fresh);

    const expired = entry({ status: 'blocked', expiring_block_since: minutesAgo(20), transient_reruns: 3 });
    expect(releaseExpiredBlock(expired, NOW, 20)).toMatchObject({
      status: 'queued',
      transient_reruns: 3,
      expiring_block_since: minutesAgo(20),
      merging_head: SHA,
    });
  });

  test('nextReady prioritizes fresh entries over expiring-block retries, then oldest-blocked first', () => {
    const prs = [
      entry({ pr: 1, expiring_block_since: minutesAgo(10) }),
      entry({ pr: 2, expiring_block_since: minutesAgo(30) }),
      entry({ pr: 3, expiring_block_since: null }),
    ];
    expect(nextReady([1, 2, 3], prs)).toBe(3);
    expect(nextReady([1, 2], prs)).toBe(2);
    expect(nextReady([], prs)).toBeUndefined();
  });

  test('releaseForNewHead resets status, head, and every retry counter', () => {
    const blocked = entry({
      status: 'blocked',
      merging_head: SHA,
      gate_absent_since: minutesAgo(30),
      gate_timeout_reruns: 1,
      rebases: 1,
      transient_reruns: 3,
      unconfirmed_attempts: 4,
      expiring_block_since: minutesAgo(5),
    });
    expect(releaseForNewHead(blocked)).toMatchObject({
      status: 'queued',
      merging_head: null,
      gate_absent_since: null,
      gate_timeout_reruns: 0,
      rebases: 0,
      transient_reruns: 0,
      unconfirmed_attempts: 0,
      expiring_block_since: null,
    });
  });

  test('applyUnconfirmedAttempt re-queues up to MAX_UNCONFIRMED_RERUNS, then sets an expiring block', () => {
    let cur = entry({ status: 'merging' });
    for (let i = 1; i <= MAX_UNCONFIRMED_RERUNS; i++) {
      cur = applyUnconfirmedAttempt(cur, NOW.toISOString());
      expect(cur).toMatchObject({ status: 'queued', merging_head: null, unconfirmed_attempts: i });
    }
    const blocked = applyUnconfirmedAttempt({ ...cur, status: 'merging' }, NOW.toISOString());
    expect(blocked).toMatchObject({
      status: 'blocked',
      last_class: 'blocked',
      unconfirmed_attempts: MAX_UNCONFIRMED_RERUNS + 1,
      expiring_block_since: NOW.toISOString(),
    });
    expect(blocked.last_reason).toContain('never confirmed');
  });

  test('applyMergeExit formats transient refusals with empty stderr without a trailing colon', () => {
    const exitCtx = { driftExitCode: 3, transientExitCode: 4, gated: false, nowIso: NOW.toISOString(), rebase: () => ({ ok: true, detail: 'UPDATED' }) };
    const requeued = applyMergeExit(entry({ status: 'merging' }), { status: 4, stderr: '   ' }, exitCtx);
    expect(requeued.action).toBe('rerun');
    expect(requeued.entry.last_reason).toBe('transient refusal (exit 4), re-queued');

    const capped = applyMergeExit(entry({ status: 'merging', transient_reruns: MAX_TRANSIENT_RERUNS }), { status: 4, stderr: '' }, exitCtx);
    expect(capped.action).toBe('none');
    expect(capped.entry.status).toBe('blocked');
    expect(capped.entry.expiring_block_since).toBe(NOW.toISOString());
    expect(capped.entry.last_reason).toBe(`transient refusal (exit 4) persisted after ${MAX_TRANSIENT_RERUNS} reruns`);
  });
});
