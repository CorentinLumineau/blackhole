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

  test('judges a GitHub Actions line without its timestamp and colour prefix', () => {
    const ts = '2026-08-12T10:00:04.0000000Z ';
    for (const line of ['// network timeout in docs', '# example: ETIMEDOUT', 'fixture: no space left on device', '"ETIMEDOUT"']) {
      expect(passesContextCheck(`${ts}${line}`)).toBe(false);
      expect(passesContextCheck(`${ts}\u001b[31m${line}\u001b[0m`)).toBe(false);
    }
    expect(passesContextCheck(`${ts}npm ERR! code ETIMEDOUT`)).toBe(true);
  });

  test('keeps a GitHub Actions annotation and a BuildKit step line, which are not comments', () => {
    expect(passesContextCheck('2026-08-12T10:00:04.0000000Z ##[error]connect ETIMEDOUT 10.0.0.1:443')).toBe(true);
    expect(passesContextCheck('2026-08-12T10:00:04.0000000Z #8 ERROR: failed to fetch: i/o timeout')).toBe(true);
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
    const isolated = isolateStepLog(full, { name: 'Run tests' });
    expect(isolated).toContain('expect(received).toBe(expected)');
    expect(isolated.split('\n')[0]).toContain('##[group]Run tests');
  });

  test('output logged inside the step group still fingerprints on its failure line', () => {
    const isolated = isolateStepLog(readLogFixture('log-genuine.txt'), { name: 'Run tests' });
    expect(fingerprintLog(isolated)).toBe(fingerprintLog('error: expect(received).toBe(expected)'));
  });

  test('a realistic job log keeps the step header and the output after ##[endgroup], up to the next step', () => {
    const isolated = isolateStepLog(readLogFixture('log-job-realistic.txt'), { name: 'Run bun test --fail-fast' });
    expect(isolated).toContain('##[group]Run bun test --fail-fast');
    expect(isolated).toContain('FAIL src/a.test.ts');
    expect(isolated).toContain('##[error]Process completed with exit code 1.');
    expect(isolated).not.toContain('Syncing repository');
    expect(isolated).not.toContain('Post job cleanup.');
  });

  test('realistic logs differing only in the FAIL line fingerprint differently through isolateStepLog', () => {
    const full = readLogFixture('log-job-realistic.txt');
    const other = full.replace('FAIL src/a.test.ts', 'FAIL src/b.test.ts');
    const a = isolateStepLog(full, { name: 'Run bun test --fail-fast' });
    const b = isolateStepLog(other, { name: 'Run bun test --fail-fast' });
    expect(fingerprintLog(a)).not.toBe('');
    expect(fingerprintLog(a)).not.toBe(fingerprintLog(b));
    expect(fingerprintLog(a)).toBe(fingerprintLog('FAIL src/a.test.ts'));
    expect(failingPaths(a)).toEqual(['src/a.test.ts']);
    expect(failingPaths(b)).toEqual(['src/b.test.ts']);
  });

  describe('a step whose name is not in the log', () => {
    const at = (time: string, line: string) => `2026-08-12T10:00:${time}00000Z ${line}`;
    const NAMED = { name: 'Run test suite', completed_at: '2026-08-12T10:00:05Z' };
    const EXIT = '##[error]Process completed with exit code 1.';
    const real = readLogFixture('log-job-realistic.txt');
    const beforeStep = (...lines: string[]) => real.replace('2026-08-12T10:00:03.0000000Z ##[group]Run bun test', () => `${lines.join('\n')}\n2026-08-12T10:00:03.0000000Z ##[group]Run bun test`);
    const afterStep = (...lines: string[]) => real.replace('2026-08-12T10:00:06.0000000Z Post job', () => `${lines.join('\n')}\n2026-08-12T10:00:06.0000000Z Post job`);
    const expected = isolateStepLog(real, { name: 'Run bun test --fail-fast' });

    test('is the step whose exit-code error has its completion time, without the steps around it', () => {
      expect(expected).toContain('FAIL src/a.test.ts');
      expect(isolateStepLog(real, NAMED)).toBe(expected);
    });

    test.each([
      ['an ignored step that failed before it', beforeStep(at('02.50', '##[group]Run bun run lint'), at('02.60', 'FAIL src/legacy.ts'), at('02.90', EXIT))],
      ['a later step that fails too', afterStep(at('05.20', '##[group]Run ./upload-report.sh'), at('06.00', 'uploading src/unrelated.ts'), at('06.10', EXIT))],
      ['a passing step that prints the same error', beforeStep(at('02.50', '##[group]Run ./replay.sh'), at('02.60', EXIT))],
    ])('is not %s', (_what, log) => {
      expect(isolateStepLog(log, NAMED)).toBe(expected);
    });

    test('names the file of a failure that lies further up than the tail', () => {
      const long = real.replace('2026-08-12T10:00:05.1000000Z ##[error]', () => `${'(pass) one more\n'.repeat(400)}2026-08-12T10:00:05.1000000Z ##[error]`);
      expect(failingPaths(isolateStepLog(long, NAMED))).toEqual(['src/a.test.ts']);
    });

    test('gives the tail when the API names no completion time, or no error line has it', () => {
      expect(isolateStepLog(real, { name: NAMED.name })).toBe(real.trim());
      expect(isolateStepLog(real, { ...NAMED, completed_at: '2026-08-12T10:00:09Z' })).toBe(real.trim());
    });
  });

  test('returns tail when step group is missing', () => {
    const full = 'line1\nline2\nerror happened';
    const isolated = isolateStepLog(full, { name: 'Missing Step' });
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

  test('a timestamped comment that names a network error does not make a failure environmental', () => {
    const at = '2026-08-12T10:00:04.0000000Z ';
    const classify = (log: string) => classifyStepLogs([{ jobId: 1, jobName: 'test', stepName: 'Run tests', log }]);
    expect(classify(`${at}// network timeout in docs\n${at}(fail) login > keeps the session`)).toBe('genuine');
    expect(classify(`${at}##[error]connect ETIMEDOUT 10.0.0.1:443`)).toBe('environment');
  });

  test('reads only the end of a step, so a retry a passing test logged earlier is not the cause', () => {
    const log = `retrying after ECONNRESET\n${'(pass) one more\n'.repeat(400)}(fail) login > keeps the session`;
    expect(classifyStepLogs([{ jobId: 1, jobName: 'test', stepName: 'Run tests', log }])).toBe('genuine');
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

  test('a named step is found by the completion time the jobs API gives', async () => {
    const steps = [{ name: 'Run test suite', conclusion: 'failure', number: 2, completed_at: '2026-08-12T10:00:05Z' }];
    const named: GhRunner = {
      ...genuineRunner,
      listJobs: async () => [{ id: 1001, name: 'test', conclusion: 'failure', run_id: 9001, steps }],
      getJobLog: async () => readLogFixture('log-job-realistic.txt'),
    };
    const result = await diagnoseCi(42, 'owner/repo', named);
    expect(result.step_logs[0].log).not.toContain('Syncing repository');
    expect(result.failing_checks[0].failingPaths).toEqual(['src/a.test.ts']);
  });

  test.each<[string, GhRunner['getJobLog']]>([
    ['the job log was not read: HTTP 410', async () => { throw new Error('HTTP 410'); }],
    ['the job log is empty', async () => ''],
  ])('the run-level fallback says why: %s', async (cause, getJobLog) => {
    const stderr = spyOn(console, 'error').mockImplementation(() => {});
    try {
      await diagnoseCi(42, 'owner/repo', { ...genuineRunner, getJobLog, getFailedRunLog: async () => '' });
      expect(stderr.mock.calls.flat()).toContain(`step-log fallback: using gh run view --log-failed for job 1001 (test), ${cause}`);
    } finally {
      stderr.mockRestore();
    }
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

describe('createGhRunner repo routing', () => {
  test('each read goes to the named repo, else to the runner default', async () => {
    const spawn = spyOn(childProcess, 'spawn').mockImplementation((_cmd, args) => {
      const endpoint = String((args as string[]).find((a) => a.startsWith('repos/')));
      const child = Object.assign(new EventEmitter(), {
        stdout: new EventEmitter(),
        stderr: new EventEmitter(),
        stdin: Object.assign(new EventEmitter(), { write: () => true, end: () => {} }),
        kill: () => true,
      });
      queueMicrotask(() => {
        const body = endpoint.includes('actions/runs?') ? { workflow_runs: [{ id: 5 }] } : endpoint.endsWith('per_page=100') ? { jobs: [{ id: 2 }] } : 'job log';
        child.stdout.emit('data', Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)));
        child.emit('close', 0, null);
      });
      return child as never;
    });
    try {
      const runner = createGhRunner('acme/default');
      expect(await runner.listWorkflowRuns('abc')).toEqual([{ id: 5 }] as never);
      expect(await runner.listJobs(5, 'acme/other')).toEqual([{ id: 2 }] as never);
      expect(await runner.getJobLog(2)).toBe('job log');
      const endpoints = spawn.mock.calls.map((call) => (call[1] as string[]).find((a) => a.startsWith('repos/')));
      expect(endpoints).toEqual([
        'repos/acme/default/actions/runs?head_sha=abc&per_page=20',
        'repos/acme/other/actions/runs/5/jobs?per_page=100',
        'repos/acme/default/actions/jobs/2/logs',
      ]);
    } finally {
      spawn.mockRestore();
    }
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

describe('#2959 a red head is read from every run that did not pass', () => {
  const runner = (runs: { conclusion: string | null }[], jobs: GhJob[]): GhRunner => ({
    getPrHeadSha: async () => 'abc',
    listWorkflowRuns: async () => runs.map((r, i) => ({ id: 9001 + i, name: 'ci', head_sha: 'abc', ...r })),
    listJobs: async (runId) => (runId === 9001 ? jobs : []),
    getJobLog: async () => readLogFixture('log-genuine.txt'),
    getFailedRunLog: async () => '',
  });
  const job = (conclusion: string | null, id = 1): GhJob => ({ id, name: `job-${id}`, conclusion, run_id: 9001 });

  test.each<[string, string | null, string]>([
    ['a run still in progress with a failed job', null, 'failure'],
    ['a cancelled run with a failed job', 'cancelled', 'failure'],
  ])('#2959 %s is diagnosed', async (_name, run, conclusion) => {
    const out = await diagnoseCi(1, 'o/r', runner([{ conclusion: run }], [job(conclusion), job('success', 2), job(null, 3)]));
    expect(out.failing_jobs.map((j) => [j.id, j.conclusion])).toEqual([[1, conclusion]]);
    expect(out.run_ids).toEqual([9001]);
    expect(out.classification).toBe('genuine');
  });

  test.each(['timed_out', 'failure'])('#2959 a job that timed out in a %s run is the environment, not the code', async (run) => {
    const out = await diagnoseCi(1, 'o/r', runner([{ conclusion: run }], [job('timed_out')]));
    expect(out.failing_jobs.map((j) => j.conclusion)).toEqual(['timed_out']);
    expect(out.classification).toBe('environment');
  });

  test('#2959 a failed job beside a timed-out one is still diagnosed from the logs', async () => {
    const out = await diagnoseCi(1, 'o/r', runner([{ conclusion: 'failure' }], [job('timed_out'), job('failure', 2)]));
    expect(out.classification).toBe('genuine');
  });

  test.each<[string, { conclusion: string | null }[], GhJob[]]>([
    ['a red commit status with no run', [], []],
    ['a startup failure with no job', [{ conclusion: 'startup_failure' }], []],
    ['only cancelled jobs', [{ conclusion: 'cancelled' }], [job('cancelled')]],
  ])('#2959 %s is undiagnosed, never genuine', async (_name, runs, jobs) => {
    const out = await diagnoseCi(1, 'o/r', runner(runs, jobs));
    expect(out).toMatchObject({ classification: 'undiagnosed', failing_jobs: [], failing_checks: [] });
  });
});

describe('#3262 memoized fallback logs and concurrent run/job reads', () => {
  test('memoizes getFailedRunLog once per run_id when multiple jobs fall back concurrently', async () => {
    const fallbackCalls: number[] = [];
    const stderr = spyOn(console, 'error').mockImplementation(() => {});
    try {
      const r: GhRunner = {
        getPrHeadSha: async () => 'abc',
        listWorkflowRuns: async () => [
          { id: 9001, name: 'verify', head_sha: 'abc', conclusion: 'failure' },
          { id: 9002, name: 'lint', head_sha: 'abc', conclusion: 'failure' },
        ],
        listJobs: async (runId) =>
          runId === 9001
            ? [
                { id: 101, name: 'shard-1', conclusion: 'failure', run_id: 9001 },
                { id: 102, name: 'shard-2', conclusion: 'failure', run_id: 9001 },
                { id: 103, name: 'shard-3', conclusion: 'failure', run_id: 9001 },
              ]
            : [{ id: 201, name: 'pr-lint', conclusion: 'failure', run_id: 9002 }],
        getJobLog: async (jobId) => {
          if (jobId === 102) throw new Error('HTTP 410');
          return '';
        },
        getFailedRunLog: async (runId) => {
          fallbackCalls.push(runId);
          return `error: failed in run ${runId}`;
        },
      };

      const result = await diagnoseCi(42, 'owner/repo', r);
      expect(fallbackCalls.sort((a, b) => a - b)).toEqual([9001, 9002]);
      expect(result.failing_jobs.map((j) => j.id)).toEqual([101, 102, 103, 201]);
      expect(result.step_logs.map((s) => [s.jobId, s.log])).toEqual([
        [101, 'error: failed in run 9001'],
        [102, 'error: failed in run 9001'],
        [103, 'error: failed in run 9001'],
        [201, 'error: failed in run 9002'],
      ]);
      expect(stderr.mock.calls.flat()).toEqual([
        'step-log fallback: using gh run view --log-failed for job 101 (shard-1), the job log is empty',
        'step-log fallback: using gh run view --log-failed for job 102 (shard-2), the job log was not read: HTTP 410',
        'step-log fallback: using gh run view --log-failed for job 103 (shard-3), the job log is empty',
        'step-log fallback: using gh run view --log-failed for job 201 (pr-lint), the job log is empty',
      ]);
    } finally {
      stderr.mockRestore();
    }
  });

  test('reads listJobs and getJobLog concurrently while preserving deterministic output order', async () => {
    let activeListJobs = 0;
    let maxConcurrentListJobs = 0;
    let activeJobLogs = 0;
    let maxConcurrentJobLogs = 0;
    const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

    const r: GhRunner = {
      getPrHeadSha: async () => 'abc',
      listWorkflowRuns: async () => [
        { id: 1, name: 'slow-run', head_sha: 'abc', conclusion: 'failure' },
        { id: 2, name: 'fast-run', head_sha: 'abc', conclusion: 'failure' },
      ],
      listJobs: async (runId) => {
        activeListJobs++;
        maxConcurrentListJobs = Math.max(maxConcurrentListJobs, activeListJobs);
        await wait(runId === 1 ? 25 : 5);
        activeListJobs--;
        return [{ id: runId * 10, name: `job-${runId}`, conclusion: 'failure', run_id: runId }];
      },
      getJobLog: async (jobId) => {
        activeJobLogs++;
        maxConcurrentJobLogs = Math.max(maxConcurrentJobLogs, activeJobLogs);
        await wait(jobId === 10 ? 25 : 5);
        activeJobLogs--;
        return `error: failure in job ${jobId}`;
      },
      getFailedRunLog: async () => '',
    };

    const result = await diagnoseCi(42, 'owner/repo', r);
    expect(maxConcurrentListJobs).toBe(2);
    expect(maxConcurrentJobLogs).toBe(2);
    expect(result.failing_jobs.map((j) => j.id)).toEqual([10, 20]);
    expect(result.step_logs.map((s) => s.jobId)).toEqual([10, 20]);
    expect(result.run_ids).toEqual([1, 2]);
  });
});
