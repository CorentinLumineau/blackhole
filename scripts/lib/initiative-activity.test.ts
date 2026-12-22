import { describe, expect, test } from 'bun:test';
import type { DecisionAction, DecisionEvent } from './decision-events.ts';
import { initiativeActivity, renderActivity, windowDays } from './initiative-activity.ts';

const NOW = new Date('2026-12-22T12:00:00.000Z');
const event = (action: DecisionAction, ts: string, initiative_id: string | null = 'a', refs: Partial<DecisionEvent['refs']> = {}, reason = 'r'): DecisionEvent => ({ ts, initiative_id, action, reason, actor: 'acct', refs: { issues: [1], ...refs } });

describe('initiativeActivity', () => {
  test('sums runs, time and pull requests per initiative, the most agent time first', () => {
    const report = initiativeActivity(
      [
        event('run', '2026-12-20T10:00:00.000Z', 'a', { seconds: 600 }),
        event('run', '2026-12-21T10:00:00.000Z', 'b', { seconds: 4000 }),
        event('run', '2026-12-21T11:00:00.000Z', 'a', { seconds: 300 }),
        event('merge', '2026-12-21T12:00:00.000Z', 'a', { pr: 7 }),
        event('merge', '2026-12-21T12:05:00.000Z', 'a', { pr: 7 }),
        event('pr-closed', '2026-12-21T13:00:00.000Z', 'a', { pr: 8 }),
        event('run', '2026-12-21T14:00:00.000Z', null, { seconds: 60 }),
      ],
      7,
      NOW,
    );
    expect(report.initiatives).toMatchObject([
      { initiative_id: 'b', runs: 1, agent_seconds: 4000, merged_prs: [], failed_prs: [] },
      { initiative_id: 'a', runs: 2, agent_seconds: 900, merged_prs: [7], failed_prs: [8] },
      { initiative_id: null, runs: 1, agent_seconds: 60 },
    ]);
  });

  test('the window keeps its first instant and leaves out what is older or later than now', () => {
    const edge = '2026-12-15T12:00:00.000Z';
    const runs = [edge, '2026-12-15T11:59:59.999Z', '2026-12-22T12:00:00.001Z'].map((ts) => event('run', ts, 'a', { seconds: 1 }));
    const report = initiativeActivity(runs, 7, NOW);
    expect(report).toMatchObject({ days: 7, since: edge, log_starts: '2026-12-15T11:59:59.999Z', initiatives: [{ runs: 1 }] });
    expect(initiativeActivity(runs, 8, NOW).initiatives[0].runs).toBe(2);
  });

  test('a run two clones logged counts once, and a merge without a number stays visible as a decision', () => {
    const started = '2026-12-21T09:00:00.000Z';
    const report = initiativeActivity([event('run', '2026-12-21T10:05:00.000Z', 'a', { started, seconds: 3900 }), event('run', '2026-12-21T10:00:00.000Z', 'a', { started, seconds: 3600 }), event('merge', '2026-12-21T11:00:00.000Z', 'a', {}, 'closed by hand')], 7, NOW);
    expect(report.initiatives).toMatchObject([{ runs: 1, agent_seconds: 3600, merged_prs: [], last_decisions: [{ action: 'merge', reason: 'closed by hand' }] }]);
  });

  test('keeps the three newest decisions', () => {
    const decided = [1, 2, 3, 4].map((h) => event('reprioritize', `2026-12-21T0${h}:00:00.000Z`, 'a', {}, `n${h}`));
    expect(initiativeActivity(decided, 7, NOW).initiatives[0].last_decisions.map((d) => d.reason)).toEqual(['n4', 'n3', 'n2']);
  });
});

describe('renderActivity', () => {
  test('prints one aligned row per initiative with its last decisions, and says when the log is younger than the window', () => {
    const events = [event('run', '2026-12-21T10:00:00.000Z', 'cashflow', { seconds: 5400 }), event('pause', '2026-12-21T11:00:00.000Z', 'cashflow', {}, 'two failures'), event('merge', '2026-12-21T12:00:00.000Z', null, { pr: 7 })];
    expect(renderActivity(initiativeActivity(events, 7, NOW)).split('\n')).toEqual([
      'Last 7 days, since 2026-12-15 UTC (the log starts 2026-12-21)',
      '',
      'Initiative       Runs  Agent time  Merged PRs  Closed PRs',
      'cashflow            1        1h30           0           0',
      '  2026-12-21 11:00 pause: two failures [acct]',
      '(no initiative)     -           -           1           0',
      '',
      '-: no run logged. Only a worker whose queue entry carried a dispatch stamp counts.',
    ]);
  });

  test('a run nobody saw end is counted without its time, and the report says so', () => {
    const run = (seconds: number, initiative: string) => event('run', '2026-12-21T10:00:00.000Z', initiative, { seconds });
    const report = initiativeActivity([run(43_200, 'a'), run(43_201, 'a'), run(1_000_000, 'b')], 7, NOW);
    expect(report.initiatives).toMatchObject([{ initiative_id: 'a', runs: 2, runs_without_time: 1, agent_seconds: 43_200 }, { initiative_id: 'b', runs: 1, runs_without_time: 1, agent_seconds: 0 }]);
    const text = renderActivity(report);
    expect(text).toMatch(/\nb +1 +\? /);
    expect(text).toEndWith('\n\nNot in the agent time: 2 runs whose end nobody saw (over 12h).');
  });

  test('says so without a log and without activity in the window', () => {
    expect(renderActivity(initiativeActivity([], 7, NOW))).toBe('Last 7 days, since 2026-12-15 UTC: no decision logged yet');
    expect(renderActivity(initiativeActivity([event('run', '2026-11-01T10:00:00.000Z')], 7, NOW))).toBe('Last 7 days, since 2026-12-15 UTC: no activity');
  });
});

test('windowDays reads whole days only', () => {
  expect([windowDays('7d'), windowDays('30d')]).toEqual([7, 30]);
  for (const bad of ['7', '0d', '-1d', '7h', 'd', '']) expect(windowDays(bad)).toBeNull();
});
