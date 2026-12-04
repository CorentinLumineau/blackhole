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

  test('returns null escape_rate when no merged PRs are in scope', () => {
    const rate = computePrSizingEscapeRate({ issues: {} }, { findings: [] }, [], started);
    expect(rate.grouped.escape_rate).toBeNull();
    expect(rate.singleton.escape_rate).toBeNull();
  });
});