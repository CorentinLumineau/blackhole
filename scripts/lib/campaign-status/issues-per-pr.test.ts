import { describe, expect, test } from 'bun:test';
import { isCutInsideWindow, issuesPerPr, ratioLine, ratioTable } from './issues-per-pr.ts';
import type { MergedPr } from './types.ts';

const NOW = Date.parse('2026-12-23T12:00:00Z');
const pr = (number: number, mergedAt: string, closes?: number[]): MergedPr => ({ number, title: `PR ${number}`, mergedAt, closes });
const whole = (prs: MergedPr[]) => ({ prs, cut_at: null });

describe('issuesPerPr', () => {
  test('counts issues, empty and grouped pull requests by UTC day and over the window', () => {
    const r = issuesPerPr(whole([pr(1, '2026-12-22T23:59:00Z', [10, 11, 12]), pr(2, '2026-12-23T00:01:00Z', [13]), pr(3, '2026-12-23T08:00:00Z', []), pr(4, '2026-12-23T09:00:00Z')]), NOW);
    expect(r.days).toEqual([
      { day: '2026-12-22', merged_prs: 1, issues: 3, ratio: 3, closing_none: 0, closing_several: 1 },
      { day: '2026-12-23', merged_prs: 3, issues: 1, ratio: 1 / 3, closing_none: 2, closing_several: 0 },
    ]);
    expect(r.week).toEqual({ merged_prs: 4, issues: 4, ratio: 1, closing_none: 2, closing_several: 1 });
  });

  test('starts at midnight six days back, so every day row is whole, and counts an issue two pull requests close once', () => {
    const r = issuesPerPr(whole([pr(1, '2026-12-16T23:59:59Z', [9]), pr(2, '2026-12-17T00:00:00Z', [10]), pr(3, '2026-12-20T00:00:00Z', [10])]), NOW);
    expect(r.week).toMatchObject({ merged_prs: 2, issues: 1, ratio: 0.5 });
  });

  test('a list that stops inside the window keeps the days it holds whole', () => {
    const r = issuesPerPr({ prs: [pr(1, '2026-12-21T19:00:00Z', [1]), pr(2, '2026-12-22T08:00:00Z', [2, 3]), pr(3, '2026-12-23T08:00:00Z', [4])], cut_at: '2026-12-21T18:00:00Z' }, NOW);
    expect(r).toMatchObject({ week: null, not_read: 'the list of pull requests reaches back to 2026-12-21T18:00:00Z only', opened_since: '2026-12-21T18:00:00Z' });
    expect(r.days.map((d) => [d.day, d.merged_prs, d.issues])).toEqual([['2026-12-22', 1, 2], ['2026-12-23', 1, 1]]);
    expect(ratioTable('acme/widgets', r).split('\n')).toEqual([
      'acme/widgets: not read (the list of pull requests reaches back to 2026-12-21T18:00:00Z only)',
      '',
      '| Day (UTC) | Merged PRs | Issues closed | Ratio | Closing none | Closing several |',
      '|---|---|---|---|---|---|',
      '| 2026-12-22 | 1 | 2 | 2.00 | 0 | 1 |',
      '| 2026-12-23 | 1 | 1 | 1.00 | 0 | 0 |',
    ]);
  });

  test('a failed read, and a list that stops inside the window, is not read', () => {
    expect(issuesPerPr(null, NOW)).toMatchObject({ week: null, days: [], not_read: 'merged pull requests not read' });
    const cut = issuesPerPr({ prs: [pr(1, '2026-12-23T09:00:00Z', [1])], cut_at: '2026-12-23T08:00:00Z' }, NOW);
    expect(cut).toMatchObject({ week: null, days: [] });
    expect(ratioLine(cut)).toBe('not read (the list of pull requests reaches back to 2026-12-23T08:00:00Z only)');
    expect(issuesPerPr({ prs: [pr(1, '2026-12-22T00:00:00Z', [1])], cut_at: '2026-12-01T00:00:00Z' }, NOW)).toMatchObject({ week: { merged_prs: 1 }, opened_since: '2026-12-01T00:00:00Z' });
    const line = (prs: MergedPr[]) => ratioLine(issuesPerPr({ prs, cut_at: '2026-12-01T00:00:00Z' }, NOW));
    expect(line([])).toBe('nothing merged; pull requests opened before 2026-12-01 not counted');
    expect(line([pr(1, '2026-12-22T00:00:00Z', [1])])).toEndWith('0 close several; pull requests opened before 2026-12-01 not counted');
  });

  test('no merge is no ratio, never 0', () => {
    const r = issuesPerPr(whole([]), NOW);
    expect(r.week?.ratio).toBeNull();
    expect(ratioLine(r)).toBe('nothing merged');
  });

  test('fails closed when cut_at is empty or unparseable', () => {
    expect(isCutInsideWindow({ cut_at: null }, NOW)).toBe(false);
    expect(isCutInsideWindow({ cut_at: '' }, NOW)).toBe(true);
    expect(isCutInsideWindow({ cut_at: 'invalid' }, NOW)).toBe(true);

    for (const badCut of ['', 'invalid']) {
      const r = issuesPerPr({ prs: [pr(1, '2026-12-23T08:00:00Z', [1])], cut_at: badCut }, NOW);
      expect(r).toMatchObject({ week: null, days: [], opened_since: badCut });
      expect(r.not_read).not.toBeNull();
    }
  });
});

test('ratioTable prints the line, a row for each day and the window', () => {
  expect(ratioTable('acme/widgets', issuesPerPr(whole([pr(1, '2026-12-23T08:00:00Z', [1, 2])]), NOW)).split('\n')).toEqual([
    'acme/widgets: 2.00 (target 2): 2 issues in 1 merged pull request, 0 close none, 1 close several',
    '',
    '| Day (UTC) | Merged PRs | Issues closed | Ratio | Closing none | Closing several |',
    '|---|---|---|---|---|---|',
    '| 2026-12-23 | 1 | 2 | 2.00 | 0 | 1 |',
    '| 7 days | 1 | 2 | 2.00 | 0 | 1 |',
  ]);
});
