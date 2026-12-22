import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import * as childProcess from 'child_process';
import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as path from 'path';
import {
  classifyStepLogs,
  createGhRunner,
  diagnoseCi,
  isolateStepLog,
  listFailingJobs,
  passesContextCheck,
  pickFailedStep,
  type GhJob,
  type GhRunner,
  type StepLog,
} from './ci-diagnosis';
import { failingPaths, fingerprintLog } from './lib/trunk-red.ts';

const root = path.resolve(import.meta.dirname, '..');
const fixturesDir = path.join(root, 'fixtures/ci-diagnosis');
const scriptPath = path.join(root, 'scripts/ci-diagnosis.ts');

function readFixture<T>(name: string): T {
  return JSON.parse(fs.readFileSync(path.join(fixturesDir, name), 'utf-8'));
}

function readLogFixture(name: string): string {
  return fs.readFileSync(path.join(fixturesDir, name), 'utf-8');
}

describe('listFailingJobs ignored checks', () => {
  const job = (name: string): GhJob => ({ id: 1, name, conclusion: 'failure', run_id: 1 });
  test('ignores nothing by default, so a failing Vercel job is diagnosed', () => {
    expect(listFailingJobs([job('Vercel Preview')]).map((j) => j.name)).toEqual(['Vercel Preview']);
  });
  test('skips jobs matching the configured patterns', () => {
    expect(listFailingJobs([job('Vercel Preview'), job('test')], ['^vercel']).map((j) => j.name)).toEqual(['test']);
  });
});

describe('passesContextCheck', () => {
  test('rejects comment and fixture lines', () => {
    expect(passesContextCheck('# example: ETIMEDOUT')).toBe(false);
    expect(passesContextCheck('// network timeout in docs')).toBe(false);
    expect(passesContextCheck('fixture: no space left on device')).toBe(false);
    expect(passesContextCheck('"ETIMEDOUT"')).toBe(false);
  });

  test('accepts real error lines', () => {
    expect(passesContextCheck('npm ERR! code ETIMEDOUT')).toBe(true);
    expect(passesContextCheck('error: expect(received).toBe(expected)')).toBe(true);
  });
});

describe('pickFailedStep', () => {
  test('returns first failed step', () => {
    const job = readFixture<{ steps: { name: string; conclusion: string; number: number }[] }>(
      'jobs-genuine.json',
    ).jobs[0];
    const step = pickFailedStep(job.steps);
    expect(step?.name).toBe('Run tests');
  });
});

describe('isolateStepLog', () => {
  test('extracts only the failed step group from a job log', () => {
    const full = readLogFixture('log-genuine.txt');
    const isolated = isolateStepLog(full, 'Run tests');
    expect(isolated).toContain('expect(received).toBe(expected)');
    expect(isolated.split('\n')[0]).toContain('##[group]Run tests');
  });

  test('output logged inside the step group still fingerprints on its failure line', () => {
    const isolated = isolateStepLog(readLogFixture('log-genuine.txt'), 'Run tests');
    expect(fingerprintLog(isolated)).toBe(fingerprintLog('error: expect(received).toBe(expected)'));
  });

  test('a realistic job log keeps the step header and the output after ##[endgroup], up to the next step', () => {
    const isolated = isolateStepLog(readLogFixture('log-job-realistic.txt'), 'Run bun test --fail-fast');
    expect(isolated).toContain('##[group]Run bun test --fail-fast');
    expect(isolated).toContain('FAIL src/a.test.ts');
    expect(isolated).toContain('##[error]Process completed with exit code 1.');
    expect(isolated).not.toContain('Syncing repository');
    expect(isolated).not.toContain('Post job cleanup.');
  });

  test('realistic logs differing only in the FAIL line fingerprint differently through isolateStepLog', () => {
    const full = readLogFixture('log-job-realistic.txt');
    const other = full.replace('FAIL src/a.test.ts', 'FAIL src/b.test.ts');
    const a = isolateStepLog(full, 'Run bun test --fail-fast');
    const b = isolateStepLog(other, 'Run bun test --fail-fast');
    expect(fingerprintLog(a)).not.toBe('');
    expect(fingerprintLog(a)).not.toBe(fingerprintLog(b));
    expect(fingerprintLog(a)).toBe(fingerprintLog('FAIL src/a.test.ts'));
    expect(failingPaths(a)).toEqual(['src/a.test.ts']);
    expect(failingPaths(b)).toEqual(['src/b.test.ts']);
  });

  describe('a step whose name is not in the log', () => {
    const RUN_NEXT = '2026-08-12T10:00:05.2000000Z ##[group]Run ./upload-report.sh\n2026-08-12T10:00:05.3000000Z uploading src/unrelated.ts\n';
    const withLaterStep = readLogFixture('log-job-realistic.txt').replace('2026-08-12T10:00:06.0000000Z Post job', `${RUN_NEXT}2026-08-12T10:00:06.0000000Z Post job`);

    test('is the step that ended in the exit-code error, without the steps around it', () => {
      const isolated = isolateStepLog(withLaterStep, 'Run test suite');
      expect(isolated).toBe(isolateStepLog(withLaterStep, 'Run bun test --fail-fast'));
      expect(isolated).toContain('##[group]Run bun test --fail-fast');
      expect(isolated).not.toContain('Syncing repository');
      expect(isolated).not.toContain('upload-report');
      expect(failingPaths(isolated)).toEqual(['src/a.test.ts']);
    });

    test('names the file of a failure that lies further up than the tail', () => {
      const long = withLaterStep.replace('##[error]Process', () => `${'(pass) one more\n'.repeat(400)}##[error]Process`);
      expect(failingPaths(isolateStepLog(long, 'Run test suite'))).toEqual(['src/a.test.ts']);
    });

    test('is the first failed one when a later step fails too', () => {
      const twice = withLaterStep.replace('uploading src/unrelated.ts', '##[error]Process completed with exit code 2.');
      expect(isolateStepLog(twice, 'Run test suite')).toContain('FAIL src/a.test.ts');
    });

    test('falls back to the tail when no command header precedes the error', () => {
      const log = 'line1\n##[error]Process completed with exit code 1.';
      expect(isolateStepLog(log, 'Run test suite')).toBe(log);
    });
  });

  test('returns tail when step group is missing', () => {
    const full = 'line1\nline2\nerror happened';
    const isolated = isolateStepLog(full, 'Missing Step');
    expect(isolated).toContain('error happened');
  });
});

describe('classifyStepLogs', () => {
  test('classifies genuine test failure', () => {
    const logs: StepLog[] = [
      {
        jobId: 1001,
        jobName: 'test',
        stepName: 'Run tests',
        log: readLogFixture('log-genuine.txt'),
      },
    ];
    expect(classifyStepLogs(logs)).toBe('genuine');
  });

  test('a passing test that names a network error does not make a failure environmental', () => {
    const log = '2026-08-12T10:00:03.1234567Z (pass) probe > returns null on ETIMEDOUT [0.20ms]\n2026-08-12T10:00:03.2234567Z (fail) login > keeps the session [2.10ms]';
    expect(classifyStepLogs([{ jobId: 1, jobName: 'test', stepName: 'Run tests', log }])).toBe('genuine');
    expect(classifyStepLogs([{ jobId: 1, jobName: 'test', stepName: 'Run tests', log: 'connect ETIMEDOUT 10.0.0.1:443' }])).toBe('environment');
  });

  test('classifies environment network timeout', () => {
    const logs: StepLog[] = [
      {
        jobId: 2001,
        jobName: 'build',
        stepName: 'Setup Node',
        log: readLogFixture('log-environment.txt'),
      },
    ];
    expect(classifyStepLogs(logs)).toBe('environment');
  });
});

describe('listFailingJobs', () => {
  test('excludes jobs matching merge_ready.ignored_checks', () => {
    const jobs = readFixture<{ jobs: GhJob[] }>('jobs-genuine.json').jobs;
    const failing = listFailingJobs(jobs, ['^Vercel']);
    expect(failing).toHaveLength(1);
    expect(failing[0].name).toBe('test');
  });
});

describe('diagnoseCi with fixture gh runner', () => {
  const genuineRunner: GhRunner = {
    getPrHeadSha: async () => readFixture<{ headRefOid: string }>('pr-head.json').headRefOid,
    listWorkflowRuns: async () => readFixture('workflow-runs.json').workflow_runs,
    listJobs: async () => readFixture<{ jobs: GhJob[] }>('jobs-genuine.json').jobs,
    getJobLog: async () => readLogFixture('log-genuine.txt'),
    getFailedRunLog: async () => readLogFixture('log-genuine.txt'),
  };

  test('returns genuine classification with isolated step logs', async () => {
    const result = await diagnoseCi(42, 'owner/repo', genuineRunner, ['^Vercel']);
    expect(result.classification).toBe('genuine');
    expect(result.failing_jobs).toHaveLength(1);
    expect(result.step_logs[0].log).toContain('expect(received).toBe(expected)');
    expect(result.run_ids).toEqual([9001]);
  });

  test('failing_checks skips a step whose log yields no fingerprint', async () => {
    const blank: GhRunner = { ...genuineRunner, getJobLog: async () => '', getFailedRunLog: async () => '' };
    const result = await diagnoseCi(42, 'owner/repo', blank);
    expect(result.failing_checks).toEqual([]);
  });

  test('exposes failing_checks (check name + stable fingerprint) for the trunk-red classifier', async () => {
    const a = await diagnoseCi(42, 'owner/repo', genuineRunner, ['^Vercel']);
    const b = await diagnoseCi(43, 'owner/repo', genuineRunner, ['^Vercel']);
    expect(a.failing_checks).toHaveLength(1);
    expect(a.failing_checks[0].check).toBe('test');
    expect(a.failing_checks[0].fingerprint).toMatch(/^[0-9a-f]{12}$/);
    expect(a.failing_checks[0].fingerprint).toBe(b.failing_checks[0].fingerprint);
  });

  test('returns environment classification', async () => {
    const envRunner: GhRunner = {
      ...genuineRunner,
      listJobs: async () => readFixture<{ jobs: GhJob[] }>('jobs-environment.json').jobs,
      getJobLog: async () => readLogFixture('log-environment.txt'),
      getFailedRunLog: async () => readLogFixture('log-environment.txt'),
    };
    const result = await diagnoseCi(42, 'owner/repo', envRunner);
    expect(result.classification).toBe('environment');
    expect(result.step_logs[0].stepName).toBe('Setup Node');
  });
});

describe('createGhRunner', () => {
  let spawnSpy: ReturnType<typeof spyOn<typeof childProcess, 'spawn'>>;

  afterEach(() => {
    spawnSpy?.mockRestore();
  });

  test('getFailedRunLog joins the REST logs of the failed jobs only', async () => {
    spawnSpy = spyOn(childProcess, 'spawn').mockImplementation((_cmd, args) => {
      const endpoint = String((args as string[]).find((a) => a.startsWith('repos/')));
      let stdout: string;
      if (endpoint.endsWith('/jobs?per_page=100')) {
        const jobs = [
          { id: 1, name: 'lint', conclusion: 'success', run_id: 9001 },
          { id: 2, name: 'test', conclusion: 'failure', run_id: 9001 },
        ];
        stdout = JSON.stringify({ jobs });
      } else {
        stdout = `log of ${endpoint}`;
      }
      const child = new EventEmitter() as childProcess.ChildProcess & {
        stdout: EventEmitter;
        stderr: EventEmitter;
        stdin: EventEmitter & { write: () => boolean; end: () => void };
        kill: () => boolean;
      };
      child.stdout = new EventEmitter() as never;
      child.stderr = new EventEmitter() as never;
      child.stdin = Object.assign(new EventEmitter(), { write: () => true, end: () => {} }) as never;
      child.kill = () => true;
      queueMicrotask(() => {
        child.stdout.emit('data', Buffer.from(stdout, 'utf-8'));
        child.emit('close', 0, null);
      });
      return child;
    });

    const runner = createGhRunner();
    const log = await runner.getFailedRunLog(9001, 'owner/repo');

    expect(log).toBe('=== test ===\nlog of repos/owner/repo/actions/jobs/2/logs');
    const endpoints = spawnSpy.mock.calls.map((call) => (call[1] as string[]).find((a) => a.startsWith('repos/')));
    expect(endpoints).toEqual(['repos/owner/repo/actions/runs/9001/jobs?per_page=100', 'repos/owner/repo/actions/jobs/2/logs']);
  });
});

describe('ci-diagnosis CLI', () => {
  test('prints usage on missing --pr', async () => {
    const proc = Bun.spawn({
      cmd: ['bun', 'run', scriptPath],
      stdout: 'pipe',
      stderr: 'pipe',
      cwd: root,
    });
    const [exitCode, stderr] = await Promise.all([
      proc.exited,
      new Response(proc.stderr).text(),
    ]);
    expect(exitCode).not.toBe(0);
    expect(stderr).toContain('--pr');
  });
});
