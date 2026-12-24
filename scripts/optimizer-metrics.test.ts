import { afterEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { AgentWaitReading } from './lib/agent-wait.ts';
import type { DecisionEvent } from './lib/decision-events.ts';
import { formatMetrics, optimizerMetrics, type MetricsInput } from './lib/optimizer-metrics.ts';

const NOW = Date.parse('2026-12-20T12:00:00.000Z');
const HOUR = 3600;
const nowS = NOW / 1000;
const merge = (daysAgo: number, issues: number[], pr: number): DecisionEvent => ({ ts: new Date(NOW - daysAgo * 24 * HOUR * 1000).toISOString(), initiative_id: null, action: 'merge', reason: 'merged', actor: 'north', refs: { issues, pr } });
const wait = (pr: number, minutes: number | null): AgentWaitReading => ({ issue: pr, pr, merged_at: new Date(NOW - 24 * HOUR * 1000).toISOString(), source: 'github-actions-runs', heads: 1, agent_wait_ms: minutes === null ? null : minutes * 60_000, reason: minutes === null ? 'no_ci_runs' : null });
const input = (over: Partial<MetricsInput> = {}): MetricsInput => ({ queue: { issues: {} }, events: [], history: [], waits: [], target: 95, asyncCi: true, days: 7, nowMs: NOW, ...over });

describe('optimizerMetrics', () => {
  test('with nothing read every figure is null, not zero', () => {
    const queue = { issues: { '1': { status: 'ready' } } };
    const m = optimizerMetrics(input({ queue, events: null, asyncCi: false }));
    expect([m.clearance.merged_issues, m.clearance.per_day, m.clearance.days_left, m.idle_budget.mean_unused_pct, m.ci_wait.median_minutes, m.ci_wait.waiting_now, m.rework.rate]).toEqual(Array(7).fill(null));
    expect(formatMetrics('acme/widgets', m)).toBe([
      'acme/widgets, last 7 days',
      '  Backlog clearance   no reading, 1 open',
      '  Budget left unused  no weekly window ended with a reading',
      '  CI wait             no reading',
      '  Rework              no reading',
    ].join('\n'));
    // A decision log without a merge was read: that is a zero.
    expect(optimizerMetrics(input({ queue })).clearance).toEqual({ merged_issues: 0, per_day: 0, open: 1, days_left: null });
  });

  test('clearance counts the issues merged in the period, each once', () => {
    const queue = { issues: { '1': { status: 'merged' }, '2': { status: 'merged' }, '3': { status: 'merged' }, '4': { status: 'ready' }, '5': { status: 'blocked' } } };
    const m = optimizerMetrics(input({ queue, events: [merge(1, [1, 2], 10), merge(2, [2], 11), merge(9, [3], 12)], days: 4 }));
    expect(m.clearance).toEqual({ merged_issues: 2, per_day: 0.5, open: 2, days_left: 4 });
  });

  test('a merged slice that leaves its issue open clears nothing, and an issue the queue dropped was cleared', () => {
    const queue = { issues: { '1': { status: 'ready', pr: 10, rounds_to_lgtm: 1 } } };
    const m = optimizerMetrics(input({ queue, events: [merge(1, [1], 10), merge(1, [2], 11)] }));
    expect(m.clearance.merged_issues).toBe(1);
    expect(m.rework).toEqual({ rate: 1, reworked: 1, pull_requests: 1, without_reading: 0 });
  });

  test('unused budget is read at the last reading of each window that ended, per account', () => {
    const row = (account: string, used_percentage: number, observed_at: number, resets_at: number) => ({ account, used_percentage, observed_at, resets_at });
    const ended = nowS - 24 * HOUR;
    const m = optimizerMetrics(input({ history: [
      row('north', 60, ended - 9 * HOUR, ended),
      row('north', 85, ended - 2 * HOUR, ended + 60),
      row('south', 97, ended - HOUR, ended),
      row('north', 10, nowS - HOUR, nowS + 100 * HOUR),
      row('north', 0, nowS - 700 * HOUR, nowS - 600 * HOUR),
    ] }));
    expect(m.idle_budget.windows.map((w) => [w.account, w.unused_pct])).toEqual([['south', 0], ['north', 10]]);
    expect(m.idle_budget.mean_unused_pct).toBe(5);
    expect(optimizerMetrics(input({ history: [row('north', 85, ended - HOUR, ended)], target: null })).idle_budget.mean_unused_pct).toBe(15);
  });

  test('CI wait is the median of what was read, with the pull requests that wait now', () => {
    const waiting = (pr: number, over: object = {}) => ({ status: 'in-flight', pr, ci_watch: { pr, head: 'sha', state: 'awaiting-ci' as const, awaiting_since: 't', settled_at: null, ...over } });
    // Two issues of one pull request, then a merged one, a stuck one, and one whose watch belongs to an earlier pull request.
    const queue = { issues: { '1': waiting(30), '2': waiting(30), '3': { ...waiting(31), status: 'merged' }, '4': waiting(32, { stuck: true }), '5': waiting(33, { pr: 29 }) } };
    const waits = [wait(1, 10), wait(2, 30), wait(3, 20), wait(4, null)];
    expect(optimizerMetrics(input({ queue, waits })).ci_wait).toEqual({ median_minutes: 20, pull_requests: 4, without_reading: 1, waiting_now: 1 });
    expect(optimizerMetrics(input({ queue, waits, asyncCi: false })).ci_wait.waiting_now).toBeNull();
    expect(optimizerMetrics(input({ waits, nowMs: NOW - 30 * HOUR * 1000 })).ci_wait).toMatchObject({ median_minutes: null, pull_requests: 0 });
  });

  test('rework is the share of merged pull requests that needed a fix round', () => {
    const queue = { issues: {
      '1': { status: 'merged', pr: 10, rounds_to_lgtm: 2 }, '2': { status: 'merged', pr: 10, rounds_to_lgtm: 2 },
      // Neither 4 nor 6 has a count its merge recorded.
      '3': { status: 'merged', pr: 11, rounds_to_lgtm: 0 }, '4': { status: 'merged', pr: 12, review_iteration: 3 }, '6': { status: 'merged', pr: 14, review_iteration: 0 }, '5': { status: 'in-flight', pr: 13, review_iteration: 4 },
    } };
    const m = optimizerMetrics(input({ queue, events: [merge(1, [1, 2], 10), merge(1, [3], 11), merge(1, [4], 12), merge(1, [6], 14)] }));
    expect(m.rework).toEqual({ rate: 0.5, reworked: 1, pull_requests: 4, without_reading: 2 });
    expect(formatMetrics('acme/widgets', m)).toContain('50% (1 of 2 merged pull requests needed a fix round, 2 more without a reading)');
  });
});

describe('optimizer-metrics command', () => {
  const dirs: string[] = [];
  afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });
  const campaign = (config: object, queue: unknown = { issues: { '1': { status: 'ready' } } }) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'optimizer-metrics-'));
    dirs.push(dir);
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(config));
    if (queue) fs.writeFileSync(path.join(dir, 'queue.json'), JSON.stringify(queue));
    return dir;
  };
  const run = (...args: string[]) => {
    const r = Bun.spawnSync(['bun', path.join(import.meta.dir, 'optimizer-metrics.ts'), ...args], { stderr: 'pipe', stdout: 'pipe' });
    return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() };
  };

  test('prints one block per campaign, and JSON on request', () => {
    const dir = campaign({ repo: 'acme/widgets' });
    fs.writeFileSync(path.join(dir, 'decisions.jsonl'), `${JSON.stringify(merge(1, [7], 70))}\n`);
    expect(run('--campaign-dir', dir, '--now', new Date(NOW).toISOString()).out).toContain('Backlog clearance   1 issues merged (0.1 a day), 1 open');
    expect(JSON.parse(run('--campaign-dir', dir, '--json').out)).toMatchObject([{ repo: 'acme/widgets', days: 7 }]);
  });

  test('reads the usage history, the CI waits and the configured target of the campaign', () => {
    const issues = { '1': { status: 'merged', pr: 10, rounds_to_lgtm: 1 }, '2': { status: 'merged', pr: 11, rounds_to_lgtm: 0 } };
    const dir = campaign({ repo: 'acme/widgets', usage_budget: { weekly: { target_at_reset: 90 } } }, { issues });
    const ended = nowS - 24 * HOUR;
    fs.writeFileSync(path.join(dir, 'decisions.jsonl'), [merge(1, [1], 10), merge(1, [2], 11)].map((e) => `${JSON.stringify(e)}\n`).join(''));
    fs.writeFileSync(path.join(dir, 'usage-history.jsonl'), `${JSON.stringify({ observed_at: ended - 2 * HOUR, used_percentage: 70, resets_at: ended, account: 'north' })}\n`);
    fs.writeFileSync(path.join(dir, 'agent-wait.json'), JSON.stringify({ schema_version: 1, readings: [wait(10, 12)] }));
    expect(run('--campaign-dir', dir, '--now', new Date(NOW).toISOString()).out.trim()).toBe([
      'acme/widgets, last 7 days',
      '  Backlog clearance   2 issues merged (0.3 a day), 0 open, 0 days left at this rate',
      '  Budget left unused  20 points below the 90% target on average over 1 window(s); last one read 2 h before its reset',
      '  CI wait             median 12 min over 1 pull requests',
      '  Rework              50% (1 of 2 merged pull requests needed a fix round)',
    ].join('\n'));
  });

  test('a campaign without a decision log has no clearance reading', () => {
    expect(run('--campaign-dir', campaign({ repo: 'acme/widgets' })).out).toContain('Backlog clearance   no reading, 1 open');
  });

  test('refuses campaigns of two domains before it reads either', () => {
    const r = run('--campaign-dir', campaign({ repo: 'acme/widgets', profile: 'pro' }), '--campaign-dir', campaign({ repo: 'jo/garden', profile: 'perso' }));
    expect(r).toMatchObject({ code: 2, out: '' });
    expect(r.err).not.toMatch(/widgets|garden/);
  });

  test('a campaign without a queue exits 1 and the others still print; a bad flag exits 2', () => {
    const r = run('--campaign-dir', campaign({ repo: 'acme/empty' }, null), '--campaign-dir', campaign({ repo: 'acme/widgets' }));
    expect(r.code).toBe(1);
    expect(r.out).toContain('acme/widgets');
    for (const bad of [['--days', '0'], ['--now', 'soon'], ['--bogus']]) expect(run(...bad).code).toBe(2);
  });
});
