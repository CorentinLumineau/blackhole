import { afterAll, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { ReadinessReader } from './lib/merge-gate/pr-readiness.ts';
import { run } from './pr-readiness.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-readiness-'));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const writeConfig = (name: string, config: unknown): string => {
  const file = path.join(dir, name);
  fs.writeFileSync(file, JSON.stringify(config));
  return file;
};
const GATED = writeConfig('gated.json', {
  repo: 'o/r',
  decisions: { owner_gate: { pending_label: 'p', approved_label: 'a', gate_workflow: 'pr-fast-gate' } },
});
const UNGATED = writeConfig('ungated.json', { repo: 'o/r', decisions: { owner_gate: { pending_label: 'p', approved_label: 'a' } } });

const reader = (over: Partial<ReadinessReader> = {}): ReadinessReader => ({
  viewPr: (_r, n) => ({ number: n, title: '', body: '', headRefName: 'b', headRefOid: `sha${n}`, state: 'OPEN', mergedAt: null, labels: [], mergeable: true }) as never,
  listCheckRunsSnapshot: () => ({ check_runs: [], check_runs_total_count: 0 }),
  listWorkflowRunsForSha: () => [],
  listLabelEvents: () => [],
  listRunJobs: () => [],
  viewHeadArrivalTime: () => '2026-12-01T10:00:00Z',
  ...over,
});

const exec = (argv: string[], r: ReadinessReader = reader()) => {
  const out: string[] = [];
  const err: string[] = [];
  const code = run(argv, { reader: r, write: (l) => out.push(l), error: (l) => err.push(l) });
  return { code, out, err };
};

describe('pr-readiness CLI', () => {
  test('a blocked PR prints its object and exits 0', () => {
    const { code, out } = exec(['--json', '12', '--config', GATED]);
    expect(code).toBe(0);
    expect(JSON.parse(out[0])).toMatchObject({ pr: 12, head_sha: 'sha12', gate_run: 'absent', blocking_reasons: ['gate-absent'] });
  });

  test('merge_ready.cancelled_clears_on_later_skip reaches readiness', () => {
    const listed = writeConfig('listed.json', {
      repo: 'o/r',
      decisions: { owner_gate: { pending_label: 'p', approved_label: 'a', gate_workflow: 'pr-fast-gate' } },
      merge_ready: { cancelled_clears_on_later_skip: ['trust'] },
    });
    const checkRun = (id: number, name: string, conclusion: string) => ({ id, name, status: 'completed', conclusion, check_suite: { id } });
    const run_ = (suite: number, conclusion: string) => ({
      id: suite, name: 'contract', status: 'completed', conclusion, check_suite_id: suite, workflow_id: 5,
      event: 'pull_request', head_branch: 'b', pull_requests: [{ number: 12, base: { ref: 'main' } }],
    });
    const forge = reader({
      listCheckRunsSnapshot: () => ({
        check_runs: [checkRun(1, 'pr-fast-gate / gate', 'success'), checkRun(10, 'trust', 'cancelled'), checkRun(11, 'trust', 'skipped')],
        check_runs_total_count: 3,
      }),
      listWorkflowRunsForSha: () => [run_(10, 'cancelled'), run_(11, 'success')],
    });
    const reasons = (config: string) => JSON.parse(exec(['--json', '12', '--config', config], forge).out[0]).blocking_reasons;
    expect(reasons(GATED)).toContain('checks-failed:trust');
    expect(reasons(listed)).not.toContain('checks-failed:trust');
  });

  test('--json 12 13 prints two lines', () => {
    const { code, out } = exec(['--json', '12', '13', '--config', GATED]);
    expect(code).toBe(0);
    expect(out.map((l) => JSON.parse(l).pr)).toEqual([12, 13]);
  });

  test('valid PR invocations with --json after PRs or with --repo override succeed', () => {
    const seen: Array<{ repo: string; pr: number }> = [];
    const spy = reader({
      viewPr: (repo, n) => {
        seen.push({ repo, pr: n });
        return { number: n, title: '', body: '', headRefName: 'b', headRefOid: `sha${n}`, state: 'OPEN', mergedAt: null, labels: [], mergeable: true } as never;
      },
    });
    const trailing = exec(['12', '--json', '--config', GATED], spy);
    expect(trailing.code).toBe(0);
    expect(trailing.out.map((l) => JSON.parse(l).pr)).toEqual([12]);

    const multiTrailing = exec(['12', '13', '--json', '--config', GATED], spy);
    expect(multiTrailing.code).toBe(0);
    expect(multiTrailing.out.map((l) => JSON.parse(l).pr)).toEqual([12, 13]);

    const withRepo = exec(['--repo', 'other/repo', '12', '--json', '--config', GATED], spy);
    expect(withRepo.code).toBe(0);
    expect(withRepo.out.map((l) => JSON.parse(l).pr)).toEqual([12]);
    expect(seen).toEqual([
      { repo: 'o/r', pr: 12 },
      { repo: 'o/r', pr: 12 },
      { repo: 'o/r', pr: 13 },
      { repo: 'other/repo', pr: 12 },
    ]);
  });

  test('a PR whose reads all fail still prints an object and exits 0', () => {
    const boom = () => { throw new Error('HTTP 500'); };
    const { code, out } = exec(['--json', '12', '--config', GATED], reader({ viewPr: boom }));
    expect(code).toBe(0);
    expect(JSON.parse(out[0]).blocking_reasons).toEqual(['pr-not-open']);
    const unreadable = exec(['--json', '12', '--config', GATED], reader({ listCheckRunsSnapshot: boom }));
    expect(JSON.parse(unreadable.out[0]).blocking_reasons).toEqual(['checks-unreadable']);
  });

  test('missing gate_workflow, no PR number, malformed PR tokens, or invalid/unknown flags exit 2 with usage without querying forge', () => {
    const queried: number[] = [];
    const spy = reader({
      viewPr: (_r, n) => {
        queried.push(n);
        throw new Error(`unexpected viewPr(${n})`);
      },
    });
    for (const argv of [
      ['--json', '12', '--config', UNGATED],
      ['--json', '12', '--config', path.join(dir, 'absent.json')],
      ['--json', '--config', GATED],
      ['--json', 'abc', '--config', GATED],
      ['--config', GATED],
      ['--repo', 'o/r', '12', '--config', GATED],
      ['--json', '12', '--bogus', 'x', '--config', GATED],
      // #3492: malformed positional tokens (even alongside a valid PR) and PR 0 / leading zeros
      ['--json', '12', '#13', '--config', GATED],
      ['--json', '0', '--config', GATED],
      ['--json', '012', '--config', GATED],
      ['12', 'abc', '--json', '--config', GATED],
      ['--json', 'foo', '12', '--config', GATED],
      ['--json', '-5', '--config', GATED],
      ['--json', '1.5', '--config', GATED],
      ['--json', '99999999999999999999999', '--config', GATED],
      // bare or empty value-taking flags
      ['--json', '12', '--repo', '--config', GATED],
      ['--json', '12', '--repo', '', '--config', GATED],
      ['--json', '12', '--config'],
      ['--json', '12', '--config', ''],
    ]) {
      const { code, out, err } = exec(argv, spy);
      expect(code, `argv=${JSON.stringify(argv)}`).toBe(2);
      expect(out).toEqual([]);
      expect(err.join('\n')).toContain('Usage:');
    }
    expect(queried).toEqual([]);
  });

  test('numeric --config filename is not misread as a PR number', () => {
    const numericCfg = writeConfig('99', {
      repo: 'o/r',
      decisions: { owner_gate: { pending_label: 'p', approved_label: 'a', gate_workflow: 'pr-fast-gate' } },
    });
    const relDir = path.dirname(numericCfg);
    const prev = process.cwd();
    process.chdir(relDir);
    try {
      const { code, out } = exec(['--json', '12', '--config', '99']);
      expect(code).toBe(0);
      expect(out.map((l) => JSON.parse(l).pr)).toEqual([12]);
    } finally {
      process.chdir(prev);
    }
  });

  test('reads gate_workflows and merge_ready.ignored_checks from config', () => {
    const cfg = writeConfig('multi.json', {
      repo: 'o/r',
      decisions: { owner_gate: { pending_label: 'p', approved_label: 'a', gate_workflow: 'pr-fast-gate', gate_workflows: ['pr-fast-gate', 'secret-scan'] } },
      merge_ready: { ignored_checks: ['^Vercel'] },
    });
    const r = reader({
      listCheckRunsSnapshot: () => ({
        check_runs: [
          { name: 'pr-fast-gate', status: 'completed', conclusion: 'success' },
          { name: 'secret-scan', status: 'in_progress', conclusion: null },
          { name: 'Vercel', status: 'in_progress', conclusion: null },
        ],
        check_runs_total_count: 3,
      }),
    });
    const { code, out } = exec(['--json', '12', '--config', cfg], r);
    expect(code).toBe(0);
    expect(JSON.parse(out[0]).blocking_reasons).toEqual(['gate-pending']);
  });
});
