import { describe, expect, test } from 'bun:test';
import type { CiVerdict } from './ci-verdict.ts';
import { checkMerge, NOT_CHECKED, type MergeCheckDeps } from './merge-check.ts';
import type { PrReadiness } from './pr-readiness.ts';

const HEAD = 'a'.repeat(40);
const GREEN: CiVerdict = { verdict: 'green', failing: [], pending: [], ignored: [] };
const boom = (): never => {
  throw new Error('HTTP 502');
};
const check = (readiness: Partial<PrReadiness> = {}, deps: Partial<MergeCheckDeps> = {}) =>
  checkMerge(
    { repo: 'o/n', pr: 4, targetBranch: 'main' },
    {
      now: () => new Date('2026-12-26T12:00:00Z'),
      readiness: () => ({
        pr: 4, head_sha: HEAD, base_ref: 'main', gate_run: { status: 'completed', conclusion: 'success' }, labels: [], mergeable: true,
        owner_approved_fresh: null, blocking_reasons: [], ...readiness,
      }),
      targetHealth: () => GREEN,
      headChecks: () => GREEN,
      review: () => ({ head_sha: HEAD, status: 'approved', reviewer: 'reviewer' }),
      pendingLabel: 'needs-owner',
      ...deps,
    },
  );

describe('checkMerge', () => {
  test('a green, reviewed PR on a green target can merge, and the unread conditions are named', () => {
    expect(check()).toMatchObject({ pr: 4, head_sha: HEAD, mergeable: true, class: 'ready', reasons: [], target: { branch: 'main', state: 'green' }, not_checked: NOT_CHECKED });
  });

  test.each<[string, Partial<PrReadiness>, string]>([
    ['is closed or unreadable', { blocking_reasons: ['pr-not-open'], head_sha: '' }, 'pr-not-open'],
    ['conflicts', { mergeable: false }, 'not-mergeable'],
    ['has an unknown mergeability', { mergeable: null }, 'mergeable-unknown'],
    ['has a failed check', { blocking_reasons: ['checks-failed:pr-lint'] }, 'checks-failed:pr-lint'],
    ['has no gate run', { gate_run: 'absent' }, 'gate run absent'],
    ['waits for the owner', { labels: ['needs-owner'], owner_approved_fresh: false }, 'owner-approval-not-fresh'],
  ])('a PR that %s cannot merge', (_name, readiness, reason) => {
    const result = check(readiness);
    expect(result.mergeable).toBe(false);
    expect(result.reasons).toContain(reason);
  });

  test.each(['owner-approval-stale', 'owner-approval-missing'])('%s blocks a PR that no longer carries the pending label', (reason) => {
    expect(check({ labels: ['owner-approved'], owner_approved_fresh: false, blocking_reasons: [reason] })).toMatchObject({ mergeable: false, reasons: [reason] });
  });

  test('two problems of the PR itself are both reported, each once', () => {
    expect(check({ blocking_reasons: ['checks-failed:lint', 'not-mergeable'], mergeable: false }).reasons.sort()).toEqual(['checks-failed:lint', 'not-mergeable']);
  });

  test.each<[string, MergeCheckDeps['review'], string]>([
    ['no review', () => null, 'no recorded review'],
    ['a review of an older head', () => ({ head_sha: 'b'.repeat(40), status: 'approved', reviewer: null }), 'review is of bbbbbbbbb, not of the head'],
    ['a refusal', () => ({ head_sha: HEAD, status: 'changes_requested', reviewer: null }), 'review: changes_requested'],
    ['unreadable comments', boom, 'review unreadable: HTTP 502'],
  ])('%s blocks', (_name, review, reason) => {
    expect(check({}, { review })).toMatchObject({ mergeable: false, class: 'ready', reasons: [reason] });
  });

  test.each<[string, MergeCheckDeps['headChecks'], string]>([
    ['a required check that never ran', () => ({ ...GREEN, verdict: 'pending', pending: ['pr-lint'] }), 'head checks pending: pr-lint'],
    ['a failed required check', () => ({ ...GREEN, verdict: 'red', failing: ['verify'] }), 'head checks red: verify'],
    ['a head where nothing ran', () => ({ ...GREEN, verdict: 'pending' }), 'head checks pending: no check ran'],
    ['unreadable head checks', boom, 'head checks unreadable: HTTP 502'],
  ])('%s blocks', (_name, headChecks, reason) => {
    expect(check({}, { headChecks })).toMatchObject({ mergeable: false, reasons: [reason] });
  });

  test('the checks of a closed PR, which has no head, are not read', () => {
    expect(check({ blocking_reasons: ['pr-not-open'], head_sha: '' }, { headChecks: boom }).reasons).not.toContain('head checks unreadable: HTTP 502');
  });

  test('a red or unreadable target blocks', () => {
    expect(check({}, { targetHealth: () => ({ ...GREEN, verdict: 'red', failing: ['ci'] }) })).toMatchObject({ mergeable: false, target: { state: 'red' } });
    expect(check({}, { targetHealth: boom })).toMatchObject({ mergeable: false, target: { state: 'unreadable' } });
  });

  test('a pending target the policy allows is not called green', () => {
    const pending = (): CiVerdict => ({ ...GREEN, verdict: 'pending', pending: ['ci'] });
    expect(check({}, { targetHealth: pending })).toMatchObject({ mergeable: false, target: { state: 'pending' } });
    expect(check({}, { targetHealth: pending, targetHealthPolicy: 'red_only' })).toMatchObject({ mergeable: true, target: { state: 'allowed' } });
  });

  test('every problem is reported in one call', () => {
    const result = check({ mergeable: false }, { review: () => null, targetHealth: boom });
    expect(result.reasons).toHaveLength(3);
  });
});
