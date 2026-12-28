import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from './lib/fs.ts';

const script = path.join(import.meta.dir, 'ci-verdict.ts');

const withFiles = (fn: (dir: string) => void) => {
  const dir = makeTempDir('ci-verdict-cli');
  try {
    fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};

describe('ci-verdict CLI', () => {
  test('exits 2 on missing --checks or malformed --required', () => {
    expect(spawnSync('bun', ['run', script], { encoding: 'utf-8' }).status).toBe(2);
    expect(spawnSync('bun', ['run', script, '--checks', 'x.json', '--required'], { encoding: 'utf-8' }).status).toBe(2);
  });

  test('#3490 exits 2 on bare or empty --config, --checks, --runs, or --required instead of failing open', () => {
    withFiles((dir) => {
      const greenFile = path.join(dir, 'green.json');
      const runsFile = path.join(dir, 'runs.json');
      fs.writeFileSync(greenFile, JSON.stringify({ total_count: 1, check_runs: [{ name: 'test', status: 'completed', conclusion: 'success' }] }));
      fs.writeFileSync(runsFile, JSON.stringify({ workflow_runs: [] }));
      const expectUsageError = (args: string[]) => {
        const res = spawnSync('bun', ['run', script, ...args], { cwd: dir, encoding: 'utf-8' });
        expect(res.status).toBe(2);
        expect(res.stdout).toBe('');
        expect(res.stderr).toMatch(/^Usage:/);
      };

      expectUsageError(['--checks', greenFile, '--config', '--runs', runsFile]);
      expectUsageError(['--checks', greenFile, '--config']);
      expectUsageError(['--checks', greenFile, '--config', '']);
      expectUsageError(['--checks', greenFile, '--config', '   ']);
      expectUsageError(['--checks', '']);
      expectUsageError(['--checks', '   ']);
      expectUsageError(['--checks', greenFile, '--runs', '']);
      expectUsageError(['--checks', greenFile, '--runs', '   ']);
      expectUsageError(['--checks', greenFile, '--runs']);
      expectUsageError(['--checks', greenFile, '--required', '   ']);
    });
  });

  test('exits 0 on green, 1 on red, and 3 on pending snapshots', () => {
    withFiles((dir) => {
      const greenFile = path.join(dir, 'green.json');
      fs.writeFileSync(greenFile, JSON.stringify({ total_count: 1, check_runs: [{ name: 'test', status: 'completed', conclusion: 'success' }] }));
      const green = spawnSync('bun', ['run', script, '--checks', greenFile, '--required', 'test'], { encoding: 'utf-8' });
      expect(green.status).toBe(0);
      expect(JSON.parse(green.stdout).verdict).toBe('green');

      const redFile = path.join(dir, 'red.json');
      fs.writeFileSync(redFile, JSON.stringify({ total_count: 1, check_runs: [{ name: 'test', status: 'completed', conclusion: 'failure' }] }));
      const red = spawnSync('bun', ['run', script, '--checks', redFile, '--required', 'test'], { encoding: 'utf-8' });
      expect(red.status).toBe(1);
      expect(JSON.parse(red.stdout).verdict).toBe('red');

      const pendingFile = path.join(dir, 'pending.json');
      fs.writeFileSync(pendingFile, JSON.stringify({ total_count: 1, check_runs: [{ name: 'test', status: 'in_progress', conclusion: null }] }));
      const pending = spawnSync('bun', ['run', script, '--checks', pendingFile, '--required', 'test'], { encoding: 'utf-8' });
      expect(pending.status).toBe(3);
      expect(JSON.parse(pending.stdout).verdict).toBe('pending');
    });
  });

  test('--target takes the checks of the target branch and holds on a missing one', () => {
    withFiles((dir) => {
      const checks = path.join(dir, 'checks.json');
      const config = path.join(dir, 'config.json');
      const verdict = (rows: string[], merge_ready: object, args: string[] = []) => {
        const check_runs = rows.map((name) => ({ name, status: 'completed', conclusion: 'success' }));
        fs.writeFileSync(checks, JSON.stringify({ total_count: check_runs.length, check_runs }));
        fs.writeFileSync(config, JSON.stringify({ merge_ready }));
        const res = spawnSync('bun', ['run', script, '--checks', checks, '--config', config, ...args], { encoding: 'utf-8' });
        return { status: res.status, pending: res.stdout ? JSON.parse(res.stdout).pending : null };
      };
      const both = { required_checks: ['unit'], target_required_checks: ['verify main', 'e2e main'] };
      expect(verdict(['verify main', 'e2e main'], both, ['--target'])).toEqual({ status: 0, pending: [] });
      expect(verdict(['verify main'], both, ['--target'])).toEqual({ status: 3, pending: ['e2e main'] });
      expect(verdict(['verify main', 'e2e main'], both)).toEqual({ status: 3, pending: ['unit'] });
      expect(verdict(['unit'], both, ['--target', '--required', 'unit'])).toEqual({ status: 0, pending: [] });
      expect(verdict(['other'], { required_checks: ['unit'] }, ['--target'])).toEqual({ status: 3, pending: ['unit'] });
      expect(verdict(['unit'], both, ['--target', 'main'])).toEqual({ status: 2, pending: null });
    });
  });

  const row = (id: number, conclusion: string, name = 'test') => ({ id, name, status: 'completed', conclusion, check_suite: { id } });
  const run = (suite: number, conclusion: string, workflow = 5) =>
    ({ check_suite_id: suite, workflow_id: workflow, event: 'pull_request', head_branch: 'feat', pull_requests: [{ number: 7, base: { ref: 'main' } }], conclusion });
  const exitWithRuns = (checkRuns: unknown[], workflowRuns: unknown[], required: string[] = [], config: Record<string, unknown> = {}) => {
    let status: number | null = null;
    withFiles((dir) => {
      const checks = path.join(dir, 'checks.json');
      const runs = path.join(dir, 'runs.json');
      fs.writeFileSync(checks, JSON.stringify({ total_count: checkRuns.length, check_runs: checkRuns }));
      fs.writeFileSync(runs, JSON.stringify({ workflow_runs: workflowRuns }));
      const configPath = path.join(dir, 'config.json');
      fs.writeFileSync(configPath, JSON.stringify(config));
      const argv = ['run', script, '--checks', checks, '--runs', runs, '--config', configPath, ...required.flatMap((r) => ['--required', r])];
      status = spawnSync('bun', argv, { encoding: 'utf-8' }).status;
    });
    return status;
  };

  test('#2937 a later cancelled duplicate of a successful run of the same workflow and PR is green', () => {
    const rows = [row(1, 'success'), row(2, 'cancelled')];
    expect(exitWithRuns(rows, [run(1, 'success'), run(2, 'cancelled')])).toBe(0);
    expect(exitWithRuns(rows, [run(1, 'success'), run(2, 'cancelled')], ['test'])).toBe(0);
  });

  test('#2937 a cancelled job no successful run has, and a gate job that never succeeded, stay red', () => {
    const runs = [run(1, 'success'), run(2, 'cancelled')];
    expect(exitWithRuns([row(1, 'success', 'test (a)'), row(2, 'cancelled', 'test (b)')], runs)).toBe(1);
    expect(exitWithRuns([row(1, 'skipped', 'e2e'), row(2, 'cancelled', 'e2e (chrome)')], runs)).toBe(1);
    const gate = { decisions: { owner_gate: { pending_label: 'p', approved_label: 'a', gate_workflow: 'gate' } } };
    const gateRows = [row(1, 'success', 'gate / a (1)'), row(2, 'cancelled', 'gate / a')];
    expect(exitWithRuns(gateRows, runs)).toBe(0);
    expect(exitWithRuns(gateRows, runs, [], gate)).toBe(1);
  });

  test('#2937 another workflow, a failure, a skip-only job and an unmet required check stay not green', () => {
    expect(exitWithRuns([row(1, 'success'), row(2, 'cancelled')], [run(1, 'success'), run(2, 'cancelled', 6)])).toBe(1);
    expect(exitWithRuns([row(1, 'success'), row(2, 'failure')], [run(1, 'success'), run(2, 'failure')])).toBe(1);
    const skippedThenCancelled = [row(1, 'success'), row(2, 'skipped', 'e2e'), row(3, 'cancelled', 'e2e')];
    const runs = [run(1, 'success'), run(2, 'success'), run(3, 'cancelled')];
    expect(exitWithRuns(skippedThenCancelled, runs)).toBe(1);
    expect(exitWithRuns([row(1, 'success'), row(2, 'cancelled', 'e2e')], [run(1, 'success'), run(2, 'cancelled')], ['e2e'])).toBe(1);
  });

  test('a later skip clears a cancelled job only when merge_ready lists it', () => {
    const rows = [row(1, 'success'), row(2, 'cancelled', 'trust'), row(3, 'skipped', 'trust')];
    const runs = [run(1, 'success'), run(2, 'cancelled'), run(3, 'success')];
    const listed = { merge_ready: { required_checks: ['test'], cancelled_clears_on_later_skip: ['trust'] } };
    expect(exitWithRuns(rows, runs, [], { merge_ready: { required_checks: ['test'] } })).toBe(1);
    expect(exitWithRuns(rows, runs, [], listed)).toBe(0);
    expect(exitWithRuns(rows, runs, ['trust'], listed)).toBe(1);
  });
});
