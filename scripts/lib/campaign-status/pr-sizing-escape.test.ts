import { describe, expect, spyOn, test } from 'bun:test';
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

  test('dedupes a finding matching both pr_ref and issue_ref, and supports queue-derived closes and HIGH/CRITICAL severities (#3295)', () => {
    const queue = {
      issues: {
        '10': { status: 'merged', pr: 100 },
        '11': { status: 'merged', pr: 101, group_members: [11, 12] },
        'blackhole#99': { status: 'merged', pr: 100 },
      },
    };
    const mergedPrs = [
      { number: 100, title: 'derived closes + cross-repo sibling', mergedAt: '2026-02-05T00:00:00.000Z' },
      { number: 101, title: 'group_members >= 2', mergedAt: '2026-02-05T00:00:00.000Z', closes: [11, 11] },
    ];
    const ledger = {
      findings: [
        // Matches both pr_ref: 100 and derived issue_ref: 10 -> counted once
        { severity: 'block', pr_ref: 100, issue_ref: 10, created_at: '2026-02-05T00:00:00.000Z' },
        // Matches duplicate closes [11, 11] with HIGH severity -> counted once
        { severity: 'high', issue_ref: 11, created_at: '2026-02-06T00:00:00.000Z' },
        // Second distinct CRITICAL finding on PR 101 -> counted
        { severity: 'CRITICAL', pr_ref: 101, created_at: '2026-02-07T00:00:00.000Z' },
        // Created before merge -> excluded
        { severity: 'BLOCK', pr_ref: 101, created_at: '2026-02-04T23:59:59.000Z' },
      ],
    };
    const rate = computePrSizingEscapeRate(queue, ledger, mergedPrs, started);
    // Both PR 100 (2 queue entries) and PR 101 (group_members length 2) are grouped
    expect(rate.grouped).toEqual({ merged_prs: 2, post_merge_regressions: 3, escape_rate: 1.5 });
    expect(rate.singleton).toEqual({ merged_prs: 0, post_merge_regressions: 0, escape_rate: null });
  });

  test('indexes queue and findings once in O(Q + F + P) instead of scanning per PR (#3295)', () => {
    const issues: Record<string, { status: string; pr: number }> = {};
    const mergedPrs = [];
    const findings = [];
    for (let i = 1; i <= 20; i++) {
      issues[String(i)] = { status: 'merged', pr: 1000 + i };
      mergedPrs.push({
        number: 1000 + i,
        title: `pr-${i}`,
        mergedAt: '2026-02-05T00:00:00.000Z',
        closes: [i],
      });
      findings.push({ severity: 'BLOCK', issue_ref: i, created_at: '2026-02-10T00:00:00.000Z' });
      findings.push({ severity: 'WARN', issue_ref: i, created_at: '2026-02-10T00:00:00.000Z' });
    }

    const parseSpy = spyOn(Date, 'parse');
    const entriesSpy = spyOn(Object, 'entries');
    try {
      const rate = computePrSizingEscapeRate({ issues }, { findings }, mergedPrs, started);
      expect(rate.singleton).toEqual({ merged_prs: 20, post_merge_regressions: 20, escape_rate: 1 });
      expect(rate.grouped).toEqual({ merged_prs: 0, post_merge_regressions: 0, escape_rate: null });
      // 1 (campaignStartedAt) + 20 (mergedAt) + 20 (qualifying BLOCK findings) = 41, not 1 + 4*20 + 20*20 = 481
      expect(parseSpy).toHaveBeenCalledTimes(41);
      expect(entriesSpy).toHaveBeenCalledTimes(1);
    } finally {
      parseSpy.mockRestore();
      entriesSpy.mockRestore();
    }
  });

  test('ignores BLOCK findings with unparseable created_at linked by pr_ref (#3510)', () => {
    const queue = { issues: { '1': { status: 'merged', pr: 50 } } };
    const ledger = {
      findings: [
        { severity: 'BLOCK', pr_ref: 50, created_at: 'not-a-date' },
      ],
    };
    const rate = computePrSizingEscapeRate(queue, ledger, [pr(50, [1])], started);
    expect(rate.singleton).toEqual({ merged_prs: 1, post_merge_regressions: 0, escape_rate: 0 });
  });

  test('ignores BLOCK findings with unparseable created_at linked by issue_ref while still counting valid post-merge findings (#3510)', () => {
    const queue = {
      issues: {
        '1': { status: 'merged', pr: 50 },
        '2': { status: 'merged', pr: 51 },
      },
    };
    const mergedPrs = [pr(50, [1]), pr(51, [2])];

    // Only unparseable issue_ref finding -> 0 regressions
    const onlyInvalid = computePrSizingEscapeRate(
      queue,
      { findings: [{ severity: 'BLOCK', issue_ref: 1, created_at: 'invalid-timestamp' }] },
      [pr(50, [1])],
      started,
    );
    expect(onlyInvalid.singleton).toEqual({ merged_prs: 1, post_merge_regressions: 0, escape_rate: 0 });

    // Mix of unparseable issue_ref/pr_ref findings and one valid post-merge finding on the same PR/issue -> 1 regression
    const mixed = computePrSizingEscapeRate(
      queue,
      {
        findings: [
          { severity: 'BLOCK', issue_ref: 1, created_at: 'not-a-date' },
          { severity: 'HIGH', pr_ref: 50, created_at: 'garbage' },
          { severity: 'BLOCK', issue_ref: 1, created_at: '2026-02-10T00:00:00.000Z' },
          { severity: 'CRITICAL', issue_ref: 2, created_at: 'not-a-date' },
        ],
      },
      mergedPrs,
      started,
    );
    expect(mixed.singleton).toEqual({ merged_prs: 2, post_merge_regressions: 1, escape_rate: 0.5 });
  });

  test('counts post-merge BLOCK finding on queue-linked sibling issue omitted from pr.closes (#4179)', () => {
    const queue = {
      issues: {
        '1': { status: 'merged', pr: 50 },
        '2': { status: 'merged', pr: 50 },
      },
    };
    const ledger = {
      findings: [block({ issue_ref: 2 })],
    };
    const rate = computePrSizingEscapeRate(queue, ledger, [pr(50, [1])], started);
    expect(rate.grouped).toEqual({ merged_prs: 1, post_merge_regressions: 1, escape_rate: 1 });
    expect(rate.singleton).toEqual({ merged_prs: 0, post_merge_regressions: 0, escape_rate: null });
  });

  test('does not misclassify a singleton PR with duplicate pr.closes entries as grouped (#4179)', () => {
    const queue = {
      issues: {
        '11': { status: 'merged', pr: 51 },
      },
    };
    const ledger = {
      findings: [block({ issue_ref: 11 })],
    };
    const rate = computePrSizingEscapeRate(queue, ledger, [pr(51, [11, 11])], started);
    expect(rate.singleton).toEqual({ merged_prs: 1, post_merge_regressions: 1, escape_rate: 1 });
    expect(rate.grouped).toEqual({ merged_prs: 0, post_merge_regressions: 0, escape_rate: null });
  });
});
