import { describe, expect, test } from 'bun:test';
import { prReviewOf } from './queue.ts';
import type { LastReview, QueueIssue } from './types.ts';

const entryWith = (last_review?: LastReview | null, review_iteration?: number): QueueIssue => ({
  status: 'in-flight',
  ...(last_review !== undefined ? { last_review } : {}),
  ...(review_iteration !== undefined ? { review_iteration } : {}),
});

describe('prReviewOf', () => {
  test('equal-timestamp ties fail closed: changes_requested beats approved in either order', () => {
    const t = '2026-12-01T10:00:00Z';
    const approved: LastReview = { status: 'approved', head_sha: 'aaa', at: t };
    const changesRequested: LastReview = { status: 'changes_requested', head_sha: 'aaa', at: t };

    expect(prReviewOf([entryWith(approved), entryWith(changesRequested)]).last_review).toEqual(changesRequested);
    expect(prReviewOf([entryWith(changesRequested), entryWith(approved)]).last_review).toEqual(changesRequested);
  });

  test('equal-timestamp ties fail closed: rethink beats approved and changes_requested in any order', () => {
    const t = '2026-12-01T10:00:00Z';
    const approved: LastReview = { status: 'approved', head_sha: 'aaa', at: t };
    const changesRequested: LastReview = { status: 'changes_requested', head_sha: 'aaa', at: t };
    const rethink: LastReview = { status: 'rethink', head_sha: 'aaa', at: t };

    expect(prReviewOf([entryWith(approved), entryWith(rethink)]).last_review).toEqual(rethink);
    expect(prReviewOf([entryWith(rethink), entryWith(approved)]).last_review).toEqual(rethink);
    expect(prReviewOf([entryWith(changesRequested), entryWith(rethink)]).last_review).toEqual(rethink);
    expect(prReviewOf([entryWith(rethink), entryWith(changesRequested)]).last_review).toEqual(rethink);
  });

  test('equal-timestamp ties fail closed: unknown non-approved status beats approved in either order', () => {
    const t = '2026-12-01T10:00:00Z';
    const approved: LastReview = { status: 'approved', head_sha: 'aaa', at: t };
    const unknown = { status: 'unknown_status', head_sha: 'aaa', at: t } as unknown as LastReview;

    expect(prReviewOf([entryWith(approved), entryWith(unknown)]).last_review).toEqual(unknown);
    expect(prReviewOf([entryWith(unknown), entryWith(approved)]).last_review).toEqual(unknown);
  });

  test('equal-timestamp ties: known blocking statuses beat unknown non-approved status', () => {
    const t = '2026-12-01T10:00:00Z';
    const unknown = { status: 'unknown_status', head_sha: 'aaa', at: t } as unknown as LastReview;
    const changesRequested: LastReview = { status: 'changes_requested', head_sha: 'aaa', at: t };
    const rethink: LastReview = { status: 'rethink', head_sha: 'aaa', at: t };

    expect(prReviewOf([entryWith(unknown), entryWith(changesRequested)]).last_review).toEqual(changesRequested);
    expect(prReviewOf([entryWith(unknown), entryWith(rethink)]).last_review).toEqual(rethink);
  });

  test('missing or unparseable timestamps map to 0 and fail closed regardless of order', () => {
    const approvedBadAt: LastReview = { status: 'approved', head_sha: 'aaa', at: 'not-a-date' };
    const changesMissingAt = { status: 'changes_requested', head_sha: 'aaa', at: '' } as LastReview;
    const rethinkUndefAt = { status: 'rethink', head_sha: 'aaa' } as unknown as LastReview;

    expect(prReviewOf([entryWith(approvedBadAt), entryWith(changesMissingAt)]).last_review).toEqual(changesMissingAt);
    expect(prReviewOf([entryWith(changesMissingAt), entryWith(approvedBadAt)]).last_review).toEqual(changesMissingAt);
    expect(prReviewOf([entryWith(approvedBadAt), entryWith(rethinkUndefAt)]).last_review).toEqual(rethinkUndefAt);
    expect(prReviewOf([entryWith(rethinkUndefAt), entryWith(approvedBadAt)]).last_review).toEqual(rethinkUndefAt);
  });

  test('strictly newer approved verdict still wins over older changes_requested or rethink', () => {
    const olderChanges: LastReview = { status: 'changes_requested', head_sha: 'aaa', at: '2026-12-01T09:59:59Z' };
    const olderRethink: LastReview = { status: 'rethink', head_sha: 'aaa', at: '2026-12-01T09:59:59Z' };
    const newerApproved: LastReview = { status: 'approved', head_sha: 'bbb', at: '2026-12-01T10:00:00Z' };

    expect(prReviewOf([entryWith(olderChanges, 1), entryWith(newerApproved, 2)])).toEqual({
      last_review: newerApproved,
      review_iteration: 2,
    });
    expect(prReviewOf([entryWith(newerApproved, 2), entryWith(olderRethink, 1)])).toEqual({
      last_review: newerApproved,
      review_iteration: 2,
    });
  });

  test('returns no last_review and max review_iteration when entries have no reviews', () => {
    expect(prReviewOf([entryWith(undefined, 1), entryWith(null, 3)])).toEqual({ review_iteration: 3 });
    expect(prReviewOf([])).toEqual({ review_iteration: 0 });
  });
});
