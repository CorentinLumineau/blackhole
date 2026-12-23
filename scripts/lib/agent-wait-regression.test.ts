import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { AGENT_WAIT_FILE, AGENT_WAIT_SOURCE, type AgentWaitReading } from './agent-wait.ts';
import { compareWait, DEFAULT_RULE, fileRegression, readRule, regressionTitle } from './agent-wait-regression.ts';
import type { ForgeIssue, IssueCreateParams, IssueListFilter } from './forge-adapter/types.ts';
import { withTempDir } from './test-fixtures.ts';

const NOW = '2026-12-23T12:00:00.000Z';
const MINUTE = 60_000;
const daysAgo = (days: number): string => new Date(Date.parse(NOW) - days * 24 * 60 * MINUTE).toISOString();

let nextPr = 100;
const reading = (minutes: number | null, days: number): AgentWaitReading => {
  const pr = nextPr++;
  return { issue: pr + 1000, pr, merged_at: daysAgo(days), source: AGENT_WAIT_SOURCE, heads: 1, agent_wait_ms: minutes === null ? null : minutes * MINUTE, reason: minutes === null ? 'no_ci_runs' : null };
};
const week = (minutes: number, days: number, count = 5): AgentWaitReading[] => Array.from({ length: count }, () => reading(minutes, days));
const waits = (before: number, recent: number): AgentWaitReading[] => [...week(before, 10), ...week(recent, 3)];

const issue = (daysOld: number, state: ForgeIssue['state']): ForgeIssue => ({ number: 7, title: regressionTitle(daysAgo(daysOld)), body: '', labels: [], milestone: null, state });

const run = async (readings: AgentWaitReading[], { existing = [], config = {} }: { existing?: ForgeIssue[]; config?: object } = {}) => {
  const created: IssueCreateParams[] = [];
  let opened = 0;
  const line = await fileRegression(readings, {
    now: NOW,
    config: config as Parameters<typeof fileRegression>[1]['config'],
    openAdapter: () => {
      opened++;
      return {
        // As the forge does: the newest first, cut at the limit, 200 when none is given.
        issueList: async ({ state, limit = 200 }: IssueListFilter) => existing.filter((i) => state === 'all' || i.state.toLowerCase() === state).slice(0, limit),
        issueCreate: async (params: IssueCreateParams) => {
          created.push(params);
          return { ...issue(0, 'OPEN'), number: 42, title: params.title };
        },
      };
    },
  });
  return { line, created, opened };
};

describe('compareWait', () => {
  test('more than the percentage above the window before is a regression, exactly that much is not', () => {
    expect(compareWait(waits(10, 13), NOW, DEFAULT_RULE).verdict).toBe('regressed');
    expect(compareWait(waits(10, 12.5), NOW, DEFAULT_RULE).verdict).toBe('steady');
  });

  test('both limits move with the config', () => {
    expect(compareWait(waits(10, 13), NOW, readRule({ agent_wait: { regression_pct: 40 } })).verdict).toBe('steady');
    const days = [...week(10, 3), ...week(13, 1)];
    expect(compareWait(days, NOW, DEFAULT_RULE).verdict).toBe('too_few');
    expect(compareWait(days, NOW, readRule({ agent_wait: { window_days: 2 } })).verdict).toBe('regressed');
  });

  test('two issues of one pull request count once', () => {
    const [first, ...rest] = week(13, 3);
    expect(compareWait([...week(10, 10), first, { ...first, issue: 1 }, ...rest], NOW, DEFAULT_RULE).recent.numbers).toBe(5);
  });

  test('a pull request older than both windows is in neither', () => {
    expect(compareWait([...waits(10, 13), ...week(60, 15, 20)], NOW, DEFAULT_RULE).before).toEqual({ median_ms: 10 * MINUTE, numbers: 5 });
  });

  test('a reading of another source is not compared', () => {
    const other = week(60, 3, 9).map((r) => ({ ...r, source: 'worker-transcripts' }) as unknown as AgentWaitReading);
    expect(compareWait([...waits(10, 10), ...other], NOW, DEFAULT_RULE).recent).toEqual({ median_ms: 10 * MINUTE, numbers: 5 });
  });
});

describe('readRule', () => {
  test('an absent block is the default rule', () => {
    expect(readRule({})).toEqual({ regression_pct: 25, window_days: 7 });
  });

  test.each([
    [{ regression_pct: 0 }, 'agent_wait.regression_pct'],
    [{ window_days: '7' }, 'agent_wait.window_days'],
    [{ window: 7 }, 'agent_wait.window: unknown key'],
    [{ toString: 3 }, 'agent_wait.toString: unknown key'],
    [[], 'expected an object'],
  ])('refuses %j', (agent_wait, message) => {
    expect(() => readRule({ agent_wait })).toThrow(message);
  });
});

describe('fileRegression', () => {
  test('files one P1 issue that names both medians and the slowest pull requests', async () => {
    const readings = waits(10, 13);
    const slow = reading(30, 1);
    const { created, line } = await run([...readings, slow], { config: { issue_labels: { campaign: 'campaign' } } });
    expect(created).toHaveLength(1);
    expect(created[0].title).toBe('[Kaizen] agent wait regressed, seen 2026-12-23');
    expect(created[0].labels).toEqual(['campaign', 'pareto:P1']);
    expect(created[0].body).toContain('13.0 min over 6 pull requests of the last 7 days, 10.0 min over 5 of the 7 days before');
    expect(created[0].body).toContain(`- PR #${slow.pr}: 30.0 min\n- PR #`);
    expect(line).toStartWith('Agent wait regression filed as #42');
  });

  test.each([
    ['open, however old', issue(90, 'OPEN'), 0],
    ['closed within two windows', issue(13, 'CLOSED'), 0],
    ['closed before that', issue(15, 'CLOSED'), 1],
    ['open, with the cause added to its title', { ...issue(1, 'OPEN'), title: `${regressionTitle(daysAgo(1))} (runner queue)` }, 0],
    ['another title', { ...issue(1, 'OPEN'), title: '[Kaizen] agent wait' }, 1],
  ])('an issue already filed, %s', async (_name, existing, filed) => {
    const { created } = await run(waits(10, 13), { existing: [existing] });
    expect(created).toHaveLength(filed);
  });

  test('an open issue behind hundreds of newer ones is still found', async () => {
    const newer = Array.from({ length: 300 }, (_, i) => ({ ...issue(0, 'CLOSED'), number: 1000 - i, title: 'other' }));
    expect((await run(waits(10, 13), { existing: [...newer, issue(20, 'OPEN')] })).created).toEqual([]);
  });

  test('a campaign scoped to a milestone is told to set it, on a new issue and on a known one', async () => {
    const config = { scope_milestone: 'v2' };
    expect((await run(waits(10, 13), { config })).line).toEndWith('Set milestone v2 on #42.');
    expect((await run(waits(10, 13), { config, existing: [issue(1, 'OPEN')] })).line).toEndWith('Set milestone v2 on #7.');
  });

  test('a median that held or fell asks the forge nothing', async () => {
    for (const recent of [10, 4]) {
      const { created, opened, line } = await run(waits(10, recent));
      expect([created.length, opened]).toEqual([0, 0]);
      expect(line).toStartWith('No agent wait regression');
    }
  });

  test('too few numbers in a window is said, and nothing is filed', async () => {
    const readings = [...week(10, 10), ...week(30, 3, 4), reading(null, 3), reading(null, 3)];
    const { created, opened, line } = await run(readings);
    expect([created.length, opened]).toEqual([0, 0]);
    expect(line).toBe('Agent wait not compared: 4 pull requests with a number in the last 7 days and 5 in the 7 days before, 5 needed in each.');
  });
});

describe('command', () => {
  const command = (args: string[]) => {
    const p = Bun.spawnSync(['bun', path.join(import.meta.dir, 'agent-wait-regression.ts'), ...args]);
    return { code: p.exitCode, out: p.stdout.toString(), err: p.stderr.toString() };
  };

  test('says that there is nothing to compare without a record, and stops on a broken one', () => {
    withTempDir('agent-wait-regression', (dir) => {
      fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ repo: 'owner/consumer', forge: 'github' }));
      expect(command(['--campaign-dir', dir])).toMatchObject({ code: 0, out: expect.stringContaining('Agent wait not compared: 0 pull requests') });
      fs.writeFileSync(path.join(dir, AGENT_WAIT_FILE), '{}');
      expect(command(['--campaign-dir', dir])).toMatchObject({ code: 1, err: expect.stringContaining('no readings array') });
    });
  });

  test.each([[[]], [['--campaign-dir', '.blackhole']], [['--campaign-dir', '/x', '--dry-run']]])('refuses %j', (args) => {
    expect(command(args).code).toBe(2);
  });
});
