import { describe, expect, test } from 'bun:test';
import type { ForgePr } from '../forge-adapter/types.ts';
import {
  approvalGap,
  attempt,
  failed,
  githubApprovalReader,
  isFailed,
  isFresh,
  readApproval,
  type ApprovalReader,
} from './pr-approval-freshness.ts';
import * as prReadinessModule from './pr-readiness.ts';

const REPO = 'o/r';
const HEAD_TIME = '2026-12-01T10:00:00Z';

const pr = (extra: Partial<ForgePr> = {}): ForgePr =>
  ({ number: 7, title: 't', body: '', headRefName: 'feat', headRepo: 'o/r', headRefOid: 'sha7', state: 'OPEN', mergedAt: null, draft: false, labels: [], mergeable: true, ...extra }) as ForgePr;

const reader = (over: Partial<ApprovalReader> = {}): ApprovalReader => ({
  listLabelEvents: () => [],
  viewHeadArrivalTime: () => HEAD_TIME,
  ...over,
});

describe('failed / isFailed / attempt', () => {
  test('captures Error messages and non-Error thrown values', () => {
    expect(failed(new Error('HTTP 502'))).toEqual({ error: 'HTTP 502' });
    expect(failed('plain failure')).toEqual({ error: 'plain failure' });
    expect(attempt(() => 42)).toBe(42);
    expect(attempt(() => { throw new Error('boom'); })).toEqual({ error: 'boom' });
  });

  test('isFailed only matches objects with a string error property', () => {
    expect(isFailed({ error: 'nope' })).toBe(true);
    expect(isFailed({ error: 123 } as unknown)).toBe(false);
    expect(isFailed(null)).toBe(false);
    expect(isFailed('error')).toBe(false);
    expect(isFailed({ labeledAt: null, headArrivedAt: HEAD_TIME })).toBe(false);
  });
});

describe('readApproval and isFresh', () => {
  test('picks the latest matching label event and passes headRepo, headRefName and headRefOid to viewHeadArrivalTime', () => {
    const calls: string[][] = [];
    const result = readApproval(
      REPO,
      pr({ headRepo: 'fork/r', headRefName: 'topic', headRefOid: 'abc123' }),
      'owner-approved',
      reader({
        listLabelEvents: () => [
          { label: 'owner-approved', created_at: '2026-12-01T08:00:00Z' },
          { label: 'other-label', created_at: '2026-12-01T12:00:00Z' },
          { label: 'owner-approved', created_at: '2026-12-01T11:00:00Z' },
        ],
        viewHeadArrivalTime: (...args) => (calls.push(args), HEAD_TIME),
      }),
    );
    expect(result).toEqual({ labeledAt: '2026-12-01T11:00:00Z', headArrivedAt: HEAD_TIME });
    expect(calls).toEqual([['fork/r', 'topic', 'abc123']]);
    expect(isFresh(result)).toBe(true);
  });

  test('returns labeledAt null when no event matches the label', () => {
    const result = readApproval(REPO, pr({ headRefOid: undefined }), 'owner-approved', reader());
    expect(result).toEqual({ labeledAt: null, headArrivedAt: HEAD_TIME });
    expect(isFresh(result)).toBe(false);
  });

  test('fails closed when headRepo is absent or a reader call throws', () => {
    expect(readApproval(REPO, pr({ headRepo: undefined }), 'owner-approved', reader())).toEqual({ error: 'head repository unknown' });
    expect(readApproval(REPO, pr(), 'owner-approved', reader({ listLabelEvents: () => { throw new Error('HTTP 500'); } }))).toEqual({ error: 'HTTP 500' });
    expect(readApproval(REPO, pr(), 'owner-approved', reader({ viewHeadArrivalTime: () => { throw new Error('HTTP 403'); } }))).toEqual({ error: 'HTTP 403' });
  });

  test('isFresh requires strictly later timestamp and rejects equal, earlier, null, invalid or Failed', () => {
    expect(isFresh({ labeledAt: '2026-12-01T10:00:01Z', headArrivedAt: HEAD_TIME })).toBe(true);
    expect(isFresh({ labeledAt: HEAD_TIME, headArrivedAt: HEAD_TIME })).toBe(false);
    expect(isFresh({ labeledAt: '2026-12-01T09:59:59Z', headArrivedAt: HEAD_TIME })).toBe(false);
    expect(isFresh({ labeledAt: null, headArrivedAt: HEAD_TIME })).toBe(false);
    expect(isFresh({ labeledAt: 'not-a-date', headArrivedAt: HEAD_TIME })).toBe(false);
    expect(isFresh({ labeledAt: '2026-12-01T11:00:00Z', headArrivedAt: 'not-a-date' })).toBe(false);
    expect(isFresh({ error: 'HTTP 500' })).toBe(false);
  });
});

describe('approvalGap and pr-readiness re-export parity', () => {
  test('classifies fresh as null, older/equal/missing as stale, and failed reads as undated', () => {
    expect(approvalGap(REPO, pr(), 'owner-approved', reader({ listLabelEvents: () => [{ label: 'owner-approved', created_at: '2026-12-01T11:00:00Z' }] }))).toBeNull();
    expect(approvalGap(REPO, pr(), 'owner-approved', reader({ listLabelEvents: () => [{ label: 'owner-approved', created_at: HEAD_TIME }] }))).toBe('stale');
    expect(approvalGap(REPO, pr(), 'owner-approved', reader({ listLabelEvents: () => [{ label: 'owner-approved', created_at: '2026-12-01T09:00:00Z' }] }))).toBe('stale');
    expect(approvalGap(REPO, pr(), 'owner-approved', reader())).toBe('stale');
    expect(approvalGap(REPO, pr({ headRepo: undefined }), 'owner-approved', reader())).toBe('undated');
    expect(approvalGap(REPO, pr(), 'owner-approved', reader({ listLabelEvents: () => { throw new Error('HTTP 502'); } }))).toBe('undated');
    expect(approvalGap(REPO, pr(), 'owner-approved', reader({ viewHeadArrivalTime: () => { throw new Error('HTTP 403'); } }))).toBe('undated');
  });

  test('pr-readiness.ts re-exports the exact same approval helpers and reader bindings', () => {
    expect(prReadinessModule.approvalGap).toBe(approvalGap);
    expect(prReadinessModule.readApproval).toBe(readApproval);
    expect(prReadinessModule.isFresh).toBe(isFresh);
    expect(prReadinessModule.githubReadinessReader.listLabelEvents).toBe(githubApprovalReader.listLabelEvents);
    expect(prReadinessModule.githubReadinessReader.viewHeadArrivalTime).toBe(githubApprovalReader.viewHeadArrivalTime);
  });
});
