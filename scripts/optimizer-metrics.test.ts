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
const input = (over: Partial<MetricsInput> = {}): MetricsInput => ({ queue: { issues: {} }, events: [], history: [], waits: [], target: 95, days: 7, nowMs: NOW, ...over });

describe('optimizerMetrics', () => {
  test('with nothing read every figure is null, not zero', () => {
    const m = optimizerMetrics(input({ queue: { issues: { '1': { status: 'ready' } } } }));
    expect([m.clearance.days_left, m.idle_budget.mean_unused_pct, m.ci_wait.median_minutes, m.rework.rate]).toEqual([null, null, null, null]);
    expect(formatMetrics('acme/widgets', m)).toContain('no reading');
  });

  test('clearance counts the issues merged in the period, each once', () => {
    const queue = { issues: { '1': { status: 'merged' }, '2': { status: 'merged' }, '3': { status: 'merged' }, '4': { status: 'ready' }, '5': { status: 'blocked' } } };
    const m = optimizerMetrics(input({ queue, events: [merge(1, [1, 2], 10), merge(2, [2], 11), merge(9, [3], 12)], days: 4 }));
    expect(m.clearance).toEqual({ merged_issues: 2, per_day: 0.5, open: 2, days_left: 4 });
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
    const watch = { head: 'sha', state: 'awaiting-ci' as const, awaiting_since: 't', settled_at: null };
    const queue = { issues: { '1': { status: 'in-flight', ci_watch: { pr: 30, ...watch } }, '2': { status: 'in-flight', ci_watch: { pr: 30, ...watch } }, '3': { status: 'merged', ci_watch: { pr: 31, ...watch } } } };
    expect(optimizerMetrics(input({ queue, waits: [wait(1, 10), wait(2, 30), wait(3, 20), wait(4, null)] })).ci_wait).toEqual({ median_minutes: 20, pull_requests: 4, without_reading: 1, waiting_now: 1 });
  });

  test('rework is the share of merged pull requests that needed a fix round', () => {
    const queue = { issues: {
      '1': { status: 'merged', pr: 10, rounds_to_lgtm: 2 }, '2': { status: 'merged', pr: 10, rounds_to_lgtm: 2 },
      '3': { status: 'merged', pr: 11, review_iteration: 0 }, '4': { status: 'merged', pr: 12 }, '5': { status: 'in-flight', pr: 13, review_iteration: 4 },
    } };
    expect(optimizerMetrics(input({ queue, events: [merge(1, [1, 2], 10), merge(1, [3], 11), merge(1, [4], 12)] })).rework).toEqual({ rate: 0.5, reworked: 1, pull_requests: 2 });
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
