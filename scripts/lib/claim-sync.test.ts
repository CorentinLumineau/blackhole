import { describe, expect, test } from 'bun:test';
import type { Initiative, QueueIssue } from './campaign-status/types.ts';
import { claimRecord as record } from './claim-ref-fake.ts';
import type { ClaimHolder, ClaimRecord, ClaimStore, ClaimTip, ClaimWrite } from './claim-ref.ts';
import { claimView, guardAfterClaim, isInheritedBranch, tendClaims } from './claim-sync.ts';

const T0 = Date.parse('2026-12-22T10:00:00Z');
const HOUR = 3_600_000;
const ME: ClaimHolder = { lane: 'claude', holder: 'aaaaaaaaaaaa' };
const OTHER: ClaimHolder = { lane: 'antigravity', holder: 'bbbbbbbbbbbb' };
const tips = (rows: Record<number, ClaimRecord>): Map<number, ClaimTip> => new Map(Object.entries(rows).map(([n, r]) => [Number(n), { oid: `o${n}`, record: r }]));

describe('guardAfterClaim', () => {
  const guard = { branches: ['antigravity/issue-7', 'blackhole/issue-7-retry', 'cursor/issue-7'].map((ref) => ({ ref, committedAt: 'x' })) };

  test('with an earlier claim, its branch and its label are work to continue; an unrelated lane still counts', () => {
    expect(guardAfterClaim(guard, record(OTHER, T0), ME)).toEqual({ branches: [{ ref: 'cursor/issue-7', committedAt: 'x' }], lapsedLanes: ['antigravity'] });
  });

  test('without one, every branch may be a session that knows no claim ref', () => {
    expect(guardAfterClaim(guard, null, ME)).toBe(guard);
  });
});

test('isInheritedBranch names only a worker branch of that issue', () => {
  const before = record(OTHER, T0);
  expect(isInheritedBranch('antigravity/issue-7', 7, before, ME)).toBe(true);
  expect(isInheritedBranch('antigravity/issue-8', 7, before, ME)).toBe(false);
  expect(isInheritedBranch('fix/7', 7, before, ME)).toBe(false);
  expect(isInheritedBranch('antigravity/issue-7', 7, undefined, ME)).toBe(false);
});

test('claimView: a live foreign claim holds, an ended one names the lane it leaves behind, an own one says nothing', () => {
  const view = claimView(tips({ 1: record(OTHER, T0), 2: record(OTHER, T0 - 9 * HOUR), 3: record(OTHER, T0, 'free'), 4: record(ME, T0 - 9 * HOUR) }), ME, T0);
  expect(view).toEqual({ held: { '1': 'in-progress:antigravity@bbbbbbbb' }, lapsed: { '2': 'antigravity', '3': 'antigravity' }, takeable: new Set(['2', '3', '4']), takenOver: {}, shared: false });
});

test('tendClaims renews what is worked on, frees what is finished and leaves the rest to expire', () => {
  const writes: ClaimWrite[] = [];
  const store: ClaimStore = { read: () => new Map(), write: (w) => (writes.push(...w), { landed: w.map((x) => x.issue) }) };
  const entry = (extra: Partial<QueueIssue>): QueueIssue => ({ title: 't', phase: 'implement', status: 'ready', depends_on: [], ...extra }) as QueueIssue;
  const issues = {
    '1': entry({ status: 'in-flight' }),
    '2': entry({ pr: 40 }),
    '3': entry({ initiative: 'a', milestone_id: 'M1' }),
    '4': entry({}),
    '5': entry({ status: 'merged', phase: 'done' }),
    '6': entry({ status: 'in-flight' }),
    '7': entry({ status: 'in-flight' }),
    '8': entry({ status: 'merged', phase: 'done' }),
  };
  const initiatives = { a: { id: 'a', topic: 'a', status: 'active', milestones: [{ id: 'M1', title: 'm', status: 'in-flight', issues: [3], depends_on: [], pr: null }] } } as unknown as Record<string, Initiative>;
  const old = record(ME, T0 - HOUR);
  const read = tips({ 1: old, 2: old, 3: old, 4: old, 5: old, 6: record(ME, T0 - 60_000), 7: record(OTHER, T0), 8: record(ME, T0 - HOUR, 'free'), 99: old });
  expect(tendClaims(store, read, { issues, initiatives }, ME, T0)).toEqual({ renewed: [1, 2, 3], freed: [5] });
  expect(writes.map((w) => [w.issue, w.parent, w.record.state])).toEqual([[1, 'o1', 'held'], [2, 'o2', 'held'], [3, 'o3', 'held'], [5, 'o5', 'free']]);
});

test('claimView: a holder is told it was taken over only by a record that says since when', () => {
  const taken = { ...record(OTHER, T0), replaced: [ME.holder] };
  expect(claimView(tips({ 1: { ...taken, since: undefined }, 2: { ...taken, since: taken.at } }), ME, T0).takenOver).toEqual({ '2': taken.at });
});
