import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import {
  AGENT_WAIT_SOURCE, MAX_RUN_PAGES, githubRunReader, measureWait, readAgentWait, recordAgentWait, summarizeAgentWait,
  type AgentWaitReading, type ReadRuns, type RunQuery, type WorkflowRun,
} from './agent-wait.ts';
import { root } from './build/paths.ts';
import { prRow } from './campaign-status/forge-fake.ts';
import type { QueueJson } from './campaign-status/types.ts';
import type { ForgePr, ForgeType } from './forge-adapter/types.ts';
import { makeTempDir } from './fs.ts';

const MINUTE = 60_000;
const at = (clock: string, day = 17): string => `2026-11-${day}T${clock}:00Z`;

const run = (from: string, to: string, extra: Partial<WorkflowRun> = {}): WorkflowRun => ({
  name: 'CI', head_branch: 'work', head_sha: 'sha1', event: 'pull_request', status: 'completed',
  created_at: at(from), run_started_at: at(from), updated_at: at(to), run_attempt: 1, ...extra,
});

const merged = (number: number, extra: Partial<ForgePr> = {}): ForgePr =>
  prRow(number, { state: 'MERGED', headRefName: 'work', createdAt: at('09:00'), mergedAt: at('12:00'), body: `Closes #${number}`, ...extra });

describe('the wait of one pull request', () => {
  const wait = (runs: WorkflowRun[], ignored: string[] = []) => measureWait(merged(1), runs, ignored);

  test('time queued before the first attempt starts counts', () => {
    expect(wait([run('10:00', '10:20', { run_started_at: at('10:10') })]).agent_wait_ms).toBe(20 * MINUTE);
  });

  test('a re-run counts its own attempt, not the gap since the run was created', () => {
    const rerun = run('10:00', '10:30', { run_attempt: 2, run_started_at: at('10:00', 18), updated_at: at('10:30', 18) });
    expect(measureWait(merged(1, { mergedAt: at('12:00', 18) }), [rerun]).agent_wait_ms).toBe(30 * MINUTE);
  });

  test('time shared by runs counts once, across heads', () => {
    const runs = [run('10:00', '10:20'), run('10:05', '10:15'), run('10:10', '10:30', { head_sha: 'sha2' }), run('11:00', '11:05', { head_sha: 'sha2' })];
    expect(wait(runs)).toEqual({ heads: 2, agent_wait_ms: 35 * MINUTE, reason: null });
  });

  test('counts only this pull request\'s own runs', () => {
    const base = run('10:00', '10:10');
    const others = [
      run('10:30', '10:40', { head_branch: 'other' }),
      run('12:30', '12:40'),
      run('08:00', '08:10'),
      run('10:30', '10:40', { event: 'schedule' }),
      run('10:30', '10:40', { name: 'Preview deploy' }),
    ];
    for (const other of others) expect({ other, ms: wait([base, other], ['^preview']).agent_wait_ms }).toEqual({ other, ms: 10 * MINUTE });
    expect(wait([base, run('10:30', '10:40', { event: 'push' })]).agent_wait_ms).toBe(20 * MINUTE);
  });

  test('no run or an unfinished run is null with its reason, never zero', () => {
    expect(wait([])).toEqual({ heads: 0, agent_wait_ms: null, reason: 'no_ci_runs' });
    expect(wait([run('10:00', '10:20'), run('10:30', '10:40', { status: 'in_progress' })])).toEqual({ heads: 1, agent_wait_ms: null, reason: 'unfinished_runs' });
  });
});

describe('the GitHub read', () => {
  const query: RunQuery = { branch: 'feat/a b', from: at('09:00'), to: at('12:00') };

  test('asks for the runs of the branch between creation and merge, to the short page', async () => {
    const endpoints: string[] = [];
    const list = await githubRunReader('acme/widgets', (endpoint) => {
      endpoints.push(endpoint);
      return { workflow_runs: [run('10:00', '10:10')] };
    })(query);
    expect(list.truncated).toBe(false);
    expect(list.runs).toHaveLength(1);
    expect(endpoints).toEqual([
      `repos/acme/widgets/actions/runs?branch=feat%2Fa%20b&created=${encodeURIComponent(`${at('09:00')}..${at('12:00')}`)}&per_page=100&page=1`,
    ]);
  });

  test('gives up after too many full pages', async () => {
    let pages = 0;
    const list = await githubRunReader('acme/widgets', () => {
      pages += 1;
      return { workflow_runs: Array.from({ length: 100 }, () => run('10:00', '10:10')) };
    })(query);
    expect(list.truncated).toBe(true);
    expect(pages).toBe(MAX_RUN_PAGES);
  });
});

describe('the record', () => {
  let dir: string;
  beforeEach(() => {
    dir = makeTempDir('agent-wait-');
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  const tenMinutes: ReadRuns = () => ({ runs: [run('10:00', '10:10')], truncated: false });
  const queue = (issues: QueueJson['issues'] = {}): QueueJson => ({ campaign_started_at: at('00:00'), issues }) as QueueJson;
  const record = (prs: ForgePr[], extra: { readRuns?: ReadRuns; forge?: ForgeType; queue?: QueueJson; now?: string } = {}) =>
    recordAgentWait({ campaignDir: dir, forge: 'github', prs, queue: queue(), config: {}, now: at('13:00'), readRuns: tenMinutes, ...extra });
  const readings = (): AgentWaitReading[] => readAgentWait(dir) ?? [];

  test('writes one reading per issue of a group pull request and reads it once', async () => {
    const calls: string[] = [];
    const readRuns: ReadRuns = (q) => {
      calls.push(q.branch);
      return tenMinutes(q);
    };
    const group = queue({ '1': { pr: 10 }, '2': { pr: 10 } });
    await record([merged(10, { body: '' })], { queue: group, readRuns });
    expect(readings().map((r) => [r.issue, r.pr, r.agent_wait_ms, r.reason])).toEqual([[1, 10, 10 * MINUTE, null], [2, 10, 10 * MINUTE, null]]);
    expect(readings()[0]).toMatchObject({ merged_at: at('12:00'), source: AGENT_WAIT_SOURCE, heads: 1 });
    await record([merged(10, { body: '' })], { queue: group, readRuns });
    expect(calls).toHaveLength(1);
  });

  test('reads the ten newest, and the eleventh on the next sync', async () => {
    const prs = Array.from({ length: 11 }, (_, i) => merged(i + 1, { mergedAt: at(`12:${String(i).padStart(2, '0')}`) }));
    await record(prs);
    expect(readings().map((r) => r.pr).sort((a, b) => a - b)).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    await record(prs);
    expect(readings()).toHaveLength(11);
  });

  test('an entry of another repository gets no reading from a pull request with the same number', async () => {
    await record([merged(10, { body: '' })], { queue: queue({ 'other#7': { pr: 10 }, '1': { pr: 10 } }) });
    expect(readings().map((r) => r.issue)).toEqual([1]);
  });

  test('leaves out a pull request merged before the campaign or still open', async () => {
    await record([merged(1, { mergedAt: at('12:00', 16) }), merged(2, { state: 'OPEN', mergedAt: null })]);
    expect(readAgentWait(dir)).toBeNull();
  });

  test.each([
    ['null', null],
    ['no wait', { issue: 1, pr: 1, merged_at: at('12:00') }],
    ['a wait that is text', { issue: 1, pr: 1, merged_at: at('12:00'), agent_wait_ms: '5' }],
    ['no merge time', { issue: 1, pr: 1, agent_wait_ms: 5 }],
    ['no pull request', { issue: 1, merged_at: at('12:00'), agent_wait_ms: 5 }],
  ])('a record with a malformed reading is refused: %s', (_, reading) => {
    const good = { issue: 2, pr: 2, merged_at: at('12:00'), agent_wait_ms: null };
    fs.writeFileSync(path.join(dir, 'agent-wait.json'), JSON.stringify({ schema_version: 1, readings: [good, reading] }));
    expect(() => readAgentWait(dir)).toThrow('reading 2 is malformed');
  });

  test('another forge, a fork head and too many runs are null with their reason', async () => {
    let calls = 0;
    const truncated: ReadRuns = () => {
      calls += 1;
      return { runs: [], truncated: true };
    };
    await record([merged(1)], { forge: 'gitea', readRuns: truncated });
    await record([merged(2, { headRepoIsFork: true })], { readRuns: truncated });
    expect(calls).toBe(0);
    await record([merged(3)], { readRuns: truncated });
    expect(readings().map((r) => [r.pr, r.agent_wait_ms, r.reason])).toEqual([[1, null, 'forge_not_read'], [2, null, 'fork_head'], [3, null, 'truncated']]);
  });

  test('a run still going right after the merge is read again, and given up after a day', async () => {
    const going: ReadRuns = () => ({ runs: [run('11:50', '11:55', { status: 'in_progress' })], truncated: false });
    await record([merged(1)], { readRuns: going });
    expect(readAgentWait(dir)).toBeNull();
    await record([merged(1)]);
    expect(readings().map((r) => r.agent_wait_ms)).toEqual([10 * MINUTE]);
    await record([merged(2)], { readRuns: going, now: at('12:00', 18) });
    expect(readings().at(-1)).toMatchObject({ pr: 2, agent_wait_ms: null, reason: 'unfinished_runs' });
  });

  test('a failed read ends the reading of this sync and keeps what was read', async () => {
    const errors = spyOn(console, 'error').mockImplementation(() => {});
    try {
      const readRuns: ReadRuns = (q) => {
        if (q.branch === 'broken') throw new Error('HTTP 403');
        return tenMinutes(q);
      };
      await record([merged(3, { mergedAt: at('11:00') }), merged(1, { headRefName: 'broken' }), merged(2, { mergedAt: at('12:30') })], { readRuns });
      expect(readings().map((r) => r.pr)).toEqual([2]);
      expect(errors.mock.calls).toHaveLength(1);
      expect(String(errors.mock.calls[0]![0])).toContain('PR #1');
    } finally {
      errors.mockRestore();
    }
  });
});

describe('the summary', () => {
  const reading = (issue: number, pr: number, minutes: number | null, day = 17): AgentWaitReading => ({
    issue, pr, merged_at: at('12:00', day), source: AGENT_WAIT_SOURCE, heads: 1,
    agent_wait_ms: minutes === null ? null : minutes * MINUTE, reason: minutes === null ? 'no_ci_runs' : null,
  });

  test('takes the median over distinct pull requests of the last 7 days and counts the unread', () => {
    const readings = [reading(1, 10, 10), reading(2, 10, 10), reading(3, 11, 30), reading(4, 12, 50), reading(5, 13, null), reading(6, 14, 500, 9)];
    expect(summarizeAgentWait(readings, at('12:00', 18))).toEqual({ median_ms: 30 * MINUTE, pull_requests: 4, without_reading: 1 });
  });

  test('has no median when nothing was read', () => {
    expect(summarizeAgentWait([reading(1, 10, null)], at('12:00', 18))).toEqual({ median_ms: null, pull_requests: 1, without_reading: 1 });
  });
});

describe('the decision record', () => {
  test('names the source and what the number does not count', () => {
    const adr = fs.readFileSync(path.join(root, 'documentation/decisions/ADR-143-agent-wait-is-ci-time-read-from-the-forge.md'), 'utf-8');
    expect(adr).toContain(AGENT_WAIT_SOURCE);
    const limits = adr.split('## What the number does not count')[1]?.split('\n## ')[0] ?? '';
    for (const limit of ['on its own machine', 'noticing it', 'owner decision', 'before its latest one', 'commit status', 'anything was blocked']) {
      expect(limits).toContain(limit);
    }
  });
});
