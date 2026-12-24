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

  test('--json 12 13 prints two lines', () => {
    const { code, out } = exec(['--json', '12', '13', '--config', GATED]);
    expect(code).toBe(0);
    expect(out.map((l) => JSON.parse(l).pr)).toEqual([12, 13]);
  });

  test('a PR whose reads all fail still prints an object and exits 0', () => {
    const boom = () => { throw new Error('HTTP 500'); };
    const { code, out } = exec(['--json', '12', '--config', GATED], reader({ viewPr: boom }));
    expect(code).toBe(0);
    expect(JSON.parse(out[0]).blocking_reasons).toEqual(['pr-not-open']);
    const unreadable = exec(['--json', '12', '--config', GATED], reader({ listCheckRunsSnapshot: boom }));
    expect(JSON.parse(unreadable.out[0]).blocking_reasons).toEqual(['checks-unreadable']);
  });

  test('missing gate_workflow, no PR number, a non-numeric --json value or an unknown flag exit 2 with usage', () => {
    for (const argv of [
      ['--json', '12', '--config', UNGATED],
      ['--json', '12', '--config', path.join(dir, 'absent.json')],
      ['--json', '--config', GATED],
      ['--json', 'abc', '--config', GATED],
      ['--config', GATED],
      ['--json', '12', '--bogus', 'x', '--config', GATED],
    ]) {
      const { code, out, err } = exec(argv);
      expect(code).toBe(2);
      expect(out).toEqual([]);
      expect(err.join('\n')).toContain('Usage:');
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

test('a campaign whose forge is outside its boundary is refused before any read', () => {
  const file = writeConfig('bounded.json', { ...JSON.parse(fs.readFileSync(GATED, 'utf-8')), boundary: { forge_hosts: ['forge.work.example'] } });
  const r = exec(['--json', '7', '--config', file], reader({ viewPr: () => { throw new Error('read'); } }));
  expect(r.code).toBe(2);
  expect(r.err[0]).toContain('boundary.forge_hosts');
});
