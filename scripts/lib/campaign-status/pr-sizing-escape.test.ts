import { describe, expect, test } from 'bun:test';
import { computePrSizingEscapeRate } from './pr-sizing-escape.ts';

describe('computePrSizingEscapeRate', () => {
  const started = '2026-01-01T00:00:00.000Z';

  test('counts BLOCK findings after merge separately for grouped and singleton PRs', () => {
    const mergedPrs = [
      { number: 10, title: 'group', mergedAt: '2026-02-01T00:00:00.000Z', closes: [1, 2] },
      { number: 11, title: 'solo', mergedAt: '2026-02-02T00:00:00.000Z', closes: [3] },
    ];
    const queue = {
      campaign_started_at: started,
      issues: {
        '1': { status: 'merged', pr: 10, group_members: [1, 2] },
        '2': { status: 'merged', pr: 10, group_members: [1, 2] },
        '3': { status: 'merged', pr: 11 },
      },
    };
    const ledger = {
      findings: [
        { severity: 'BLOCK', issue_ref: 1, created_at: '2026-02-03T00:00:00.000Z' },
        { severity: 'WARN', issue_ref: 2, created_at: '2026-02-03T00:00:00.000Z' },
        { severity: 'BLOCK', issue_ref: 3, created_at: '2026-01-01T00:00:00.000Z' },
        { severity: 'BLOCK', pr_ref: 11, created_at: '2026-02-04T00:00:00.000Z' },
      ],
    };
    const rate = computePrSizingEscapeRate(queue, ledger, mergedPrs, started);
    expect(rate.grouped).toEqual({ merged_prs: 1, post_merge_regressions: 1, escape_rate: 1 });
    expect(rate.singleton).toEqual({ merged_prs: 1, post_merge_regressions: 1, escape_rate: 1 });
  });

  const block = (over: object) => ({ severity: 'BLOCK', created_at: '2026-02-10T00:00:00.000Z', ...over });
  const pr = (number: number, closes: number[]) => ({ number, title: '', mergedAt: '2026-02-05T00:00:00.000Z', closes });

  test('rates only the PRs whose merge was read: a done queue entry alone is not a merged PR', () => {
    const queue = { refreshed_at: '2026-02-20T00:00:00.000Z', issues: { '1': { status: 'merged', pr: 50 }, '4': { status: 'closed', pr: 60 }, '5': { status: 'merged', pr: 70 } } };
    const rate = computePrSizingEscapeRate(queue, { findings: [block({ pr_ref: 50 }), block({ pr_ref: 70 })] }, [pr(70, [5])], started);
    expect(rate.singleton).toEqual({ merged_prs: 1, post_merge_regressions: 1, escape_rate: 1 });
    expect(rate.grouped).toEqual({ merged_prs: 0, post_merge_regressions: 0, escape_rate: null });
  });

  test('every number is null when the merged PRs were not read', () => {
    const notRead = { merged_prs: null, post_merge_regressions: null, escape_rate: null };
    expect(computePrSizingEscapeRate({ issues: { '1': { status: 'merged', pr: 50 } } }, { findings: [] }, null, started)).toEqual({ grouped: notRead, singleton: notRead });
  });

  test('a PR without a readable merge time is not rated', () => {
    const rate = computePrSizingEscapeRate({ issues: {} }, { findings: [] }, [{ ...pr(50, [1]), mergedAt: '' }], null);
    expect(rate.singleton.merged_prs).toBe(0);
  });

  test('a PR that several queue entries share is grouped, although its body closes one issue', () => {
    const queue = { issues: { '1': { status: 'merged', pr: 50 }, '2': { status: 'merged', pr: 50 } } };
    expect(computePrSizingEscapeRate(queue, { findings: [] }, [pr(50, [1])], started).grouped.merged_prs).toBe(1);
  });

  test('returns null escape_rate when no merged PRs are in scope', () => {
    const rate = computePrSizingEscapeRate({ issues: {} }, { findings: [] }, [], started);
    expect(rate.grouped.escape_rate).toBeNull();
    expect(rate.singleton.escape_rate).toBeNull();
  });
});