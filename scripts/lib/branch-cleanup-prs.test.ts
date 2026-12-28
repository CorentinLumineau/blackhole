import { describe, expect, test } from 'bun:test';
import type { ForgePr } from './forge-adapter/types.ts';
import { indexClosedPrs, indexOpenPrs, listOpenPrs, prListReader, type PrReads } from './branch-cleanup-prs.ts';
import * as cleanupBarrel from './merged-branch-cleanup.ts';

const SHA_A = '1111111111111111111111111111111111111111';
const SHA_B = '2222222222222222222222222222222222222222';

const makePr = (overrides: Partial<ForgePr>): ForgePr => ({
  number: 1,
  title: 'PR',
  body: '',
  headRefName: 'antigravity/issue-1',
  headRefOid: SHA_A,
  baseRefName: 'main',
  state: 'MERGED',
  mergedAt: '2026-12-01T10:00:00Z',
  ...overrides,
});

describe('listOpenPrs', () => {
  test('returns truncated: false when response is shorter than requested limit', async () => {
    const limits: number[] = [];
    const res = await listOpenPrs({
      prList: async (filter) => {
        limits.push(filter?.limit ?? 0);
        return [makePr({ number: 1, state: 'OPEN', mergedAt: null })];
      },
    });
    expect(limits).toEqual([100]);
    expect(res.truncated).toBe(false);
    expect(res.prs).toHaveLength(1);
  });

  test('grows limit by 4x on full pages and marks truncated at max limit (6400)', async () => {
    const limits: number[] = [];
    const res = await listOpenPrs({
      prList: async (filter) => {
        const limit = filter?.limit ?? 0;
        limits.push(limit);
        return Array.from({ length: limit }, (_, i) =>
          makePr({ number: i + 1, headRefName: `b-${i}`, state: 'OPEN', mergedAt: null }),
        );
      },
    });
    expect(limits).toEqual([100, 400, 1600, 6400]);
    expect(res.truncated).toBe(true);
    expect(res.prs).toHaveLength(6400);
  });
});

describe('prListReader', () => {
  test('caches open PRs, batches later() on first call, deduplicates asked branches, and accumulates closed PRs', async () => {
    let openCalls = 0;
    const closedAsked: string[][] = [];
    const adapter: PrReads = {
      prList: async () => {
        openCalls++;
        return [makePr({ number: 10, headRefName: 'open-branch', state: 'OPEN', mergedAt: null })];
      },
      closedPrsOf: async (branches) => {
        closedAsked.push([...branches]);
        const isSecond = closedAsked.length === 2;
        return {
          prs: branches.map((b, i) => makePr({ number: (isSecond ? 200 : 100) + i, headRefName: b })),
          truncated: isSecond,
        };
      },
    };

    const read = prListReader(adapter, () => ['b-later', 'b-1']);

    const first = await read(['b-1', 'b-2']);
    expect(openCalls).toBe(1);
    expect(closedAsked).toEqual([['b-1', 'b-2', 'b-later']]);
    expect(first.open).toHaveLength(1);
    expect(first.closed.map((p) => p.headRefName)).toEqual(['b-1', 'b-2', 'b-later']);
    expect(first.openTruncated).toBe(false);
    expect(first.closedTruncated).toBe(false);

    // Asking for already-cached branches makes zero additional forge calls
    const cached = await read(['b-later', 'b-1']);
    expect(openCalls).toBe(1);
    expect(closedAsked).toHaveLength(1);
    expect(cached.closed).toHaveLength(3);

    // Asking for a new branch queries only that branch and OR-accumulates closedTruncated
    const second = await read(['b-1', 'b-3']);
    expect(openCalls).toBe(1);
    expect(closedAsked).toEqual([['b-1', 'b-2', 'b-later'], ['b-3']]);
    expect(second.closed.map((p) => p.headRefName)).toEqual(['b-1', 'b-2', 'b-later', 'b-3']);
    expect(second.closedTruncated).toBe(true);
  });
});

describe('indexOpenPrs', () => {
  test('keeps the first open PR per head and collects all non-empty bases', () => {
    const first = makePr({ number: 1, headRefName: 'h1', baseRefName: 'main', state: 'OPEN', mergedAt: null });
    const dup = makePr({ number: 2, headRefName: 'h1', baseRefName: 'parent-branch', state: 'OPEN', mergedAt: null });
    const noBase = makePr({ number: 3, headRefName: 'h2', baseRefName: '', state: 'OPEN', mergedAt: null });

    const { byHead, bases } = indexOpenPrs([first, dup, noBase]);
    expect(byHead.get('h1')).toBe(first);
    expect(byHead.get('h2')).toBe(noBase);
    expect(bases).toEqual(new Set(['main', 'parent-branch']));
  });
});

describe('indexClosedPrs', () => {
  test('selects latest merged PR by mergedAt then number, and tracks first closed PR per head', () => {
    const unmerged = makePr({ number: 5, headRefName: 'only-closed', state: 'CLOSED', mergedAt: null });
    const older = makePr({ number: 10, headRefName: 'b1', headRefOid: SHA_A, mergedAt: '2026-12-01T08:00:00Z' });
    const tiedLow = makePr({ number: 11, headRefName: 'b1', headRefOid: SHA_A, mergedAt: '2026-12-02T08:00:00Z' });
    const tiedHigh = makePr({ number: 12, headRefName: 'b1', headRefOid: SHA_B, mergedAt: '2026-12-02T08:00:00Z' });
    const noTimestamp = makePr({ number: 99, headRefName: 'b1', headRefOid: SHA_A, mergedAt: null });

    const { latestMergedByHead, firstClosedByHead } = indexClosedPrs([unmerged, older, tiedLow, tiedHigh, noTimestamp]);
    expect(firstClosedByHead.get('only-closed')).toBe(unmerged);
    expect(latestMergedByHead.get('only-closed')).toBeUndefined();
    expect(firstClosedByHead.get('b1')).toBe(older);
    expect(latestMergedByHead.get('b1')).toBe(tiedHigh);
  });
});

describe('barrel re-export parity', () => {
  test('merged-branch-cleanup re-exports identical prListReader reference', () => {
    expect(cleanupBarrel.prListReader).toBe(prListReader);
  });
});
