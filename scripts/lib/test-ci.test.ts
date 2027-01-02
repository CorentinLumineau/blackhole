import { describe, expect, spyOn, test } from 'bun:test';
import { spawn, spawnSync, type SpawnOptions } from 'node:child_process';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from './fs.ts';
import {
  DEFAULT_WORKERS,
  PASS_TIMEOUT_EXIT,
  PASS_TIMEOUT_MS,
  SERIAL_TEST_FILES,
  TEST_TIMEOUT_MS,
  UNSHARDED_PARALLEL_IDLE_TIMEOUT_MS,
  UNSHARDED_PARALLEL_TIMEOUT_MS,
  buildParallelCommand,
  buildSerialCommand,
  descendantPids,
  parsePositiveInt,
  passIdleTimeoutMs,
  passTimeoutMs,
  readRecordedExit,
  resolveWorkers,
  runTestCi,
  spawnBounded,
  TIMINGS_FILE,
  wrapCommand,
} from './test-ci.ts';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');

describe('parsePositiveInt', () => {
  test('accepts positive base-10 integers and trims surrounding whitespace', () => {
    expect(parsePositiveInt('1')).toBe(1);
    expect(parsePositiveInt('4')).toBe(4);
    expect(parsePositiveInt(' 12 ')).toBe(12);
  });

  test.each([undefined, '', '   ', '0', '-2', '1.5', '3abc', 'abc', '01'])('rejects %p', (raw) => {
    expect(parsePositiveInt(raw)).toBeUndefined();
  });
});

describe('resolveWorkers', () => {
  test('defaults to DEFAULT_WORKERS when no flag or cap env is given', () => {
    expect(resolveWorkers({ env: {} })).toBe(DEFAULT_WORKERS);
  });

  test('honors explicit --workers flag', () => {
    expect(resolveWorkers({ workersFlag: '3', env: {} })).toBe(3);
  });

  test('bounds workers by capEnvName when lower, keeps requested count when cap is higher or absent', () => {
    expect(resolveWorkers({ workersFlag: '3', capEnvName: 'MBA_JOB_WORKERS', env: { MBA_JOB_WORKERS: '2' } })).toBe(2);
    expect(resolveWorkers({ workersFlag: '3', capEnvName: 'MBA_JOB_WORKERS', env: { MBA_JOB_WORKERS: '6' } })).toBe(3);
    expect(resolveWorkers({ workersFlag: '3', capEnvName: 'MBA_JOB_WORKERS', env: {} })).toBe(3);
    expect(resolveWorkers({ workersFlag: '3', capEnvName: 'MBA_JOB_WORKERS', env: { MBA_JOB_WORKERS: 'invalid' } })).toBe(3);
  });

  test('throws on non-positive or non-integer --workers', () => {
    expect(() => resolveWorkers({ workersFlag: '0', env: {} })).toThrow(/Invalid --workers/);
    expect(() => resolveWorkers({ workersFlag: 'abc', env: {} })).toThrow(/Invalid --workers/);
  });
});

describe('command builders', () => {
  test('buildParallelCommand sets timeout, --parallel=<N>, and ignores every serial file', () => {
    expect(buildParallelCommand(4, ['scripts/a.test.ts', 'scripts/b.test.ts'], 60_000)).toEqual([
      'bun',
      'test',
      '--timeout',
      '60000',
      '--parallel=4',
      '--timings=fixtures/test-timings.json',
      '--path-ignore-patterns',
      'scripts/a.test.ts',
      '--path-ignore-patterns',
      'scripts/b.test.ts',
    ]);
  });

  test('the committed timings have the form bun reads', () => {
    const { version, files } = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, TIMINGS_FILE), 'utf8')) as { version: number; files: Record<string, number> };
    expect(version).toBe(1);
    expect(Object.entries(files).filter(([file, ms]) => !/^[\w./-]+\.test\.ts$/.test(file) || !(ms > 0))).toEqual([]);
    expect(Object.keys(files)).toContain('scripts/e2e.test.ts');
  });

  test('two shards run every file once when the timings miss a file and name one that is gone', () => {
    const dir = makeTempDir('test-timings');
    try {
      const names = ['a', 'b', 'c', 'new'].map((n) => `${n}.test.ts`);
      for (const n of names) {
        fs.writeFileSync(path.join(dir, n), `import { test } from 'bun:test';\ntest('t', () => require('fs').appendFileSync(process.env.RAN, '${n}\\n'));\n`);
      }
      fs.mkdirSync(path.join(dir, path.dirname(TIMINGS_FILE)));
      fs.writeFileSync(path.join(dir, TIMINGS_FILE), JSON.stringify({ version: 1, files: { 'a.test.ts': 9000, 'gone.test.ts': 8000, 'b.test.ts': 10, 'c.test.ts': 10 } }));
      const ran = [1, 2].map((shard) => {
        const [cmd, ...args] = buildParallelCommand(1, [], TEST_TIMEOUT_MS, `${shard}/2`);
        const log = path.join(dir, `ran-${shard}`);
        expect(spawnSync(cmd, args, { cwd: dir, env: { ...process.env, RAN: log } }).status).toBe(0);
        return fs.readFileSync(log, 'utf8').trim().split('\n');
      });
      expect(ran.flat().sort()).toEqual([...names].sort());
      // Without the timings, bun deals the files out in turn and this shard gets a second one.
      expect(ran.find((files) => files.includes('a.test.ts'))).toEqual(['a.test.ts']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('buildSerialCommand runs every serial file with timeout and no --parallel flag', () => {
    const cmd = buildSerialCommand(['scripts/a.test.ts', 'scripts/b.test.ts'], TEST_TIMEOUT_MS);
    expect(cmd).toEqual(['bun', 'test', '--timeout', '60000', 'scripts/a.test.ts', 'scripts/b.test.ts']);
    expect(cmd.some((a) => a.startsWith('--parallel'))).toBe(false);
  });
});

describe('passTimeoutMs and passIdleTimeoutMs (#3771, #4137)', () => {
  test('gives unsharded parallel passes a 35-minute upper bound with a 3-minute idle watchdog while keeping sharded and serial passes at 10 minutes with no idle timeout', () => {
    expect(PASS_TIMEOUT_MS).toBe(600_000);
    expect(UNSHARDED_PARALLEL_TIMEOUT_MS).toBe(2_100_000);
    expect(UNSHARDED_PARALLEL_IDLE_TIMEOUT_MS).toBe(180_000);
    expect(UNSHARDED_PARALLEL_IDLE_TIMEOUT_MS).toBeLessThan(UNSHARDED_PARALLEL_TIMEOUT_MS);
    expect(passTimeoutMs('parallel')).toBe(UNSHARDED_PARALLEL_TIMEOUT_MS);
    expect(passTimeoutMs('parallel', '1/2')).toBe(PASS_TIMEOUT_MS);
    expect(passTimeoutMs('parallel', '2/2')).toBe(PASS_TIMEOUT_MS);
    expect(passTimeoutMs('serial')).toBe(PASS_TIMEOUT_MS);
    expect(passIdleTimeoutMs('parallel')).toBe(UNSHARDED_PARALLEL_IDLE_TIMEOUT_MS);
    expect(passIdleTimeoutMs('parallel', '1/2')).toBeUndefined();
    expect(passIdleTimeoutMs('parallel', '2/2')).toBeUndefined();
    expect(passIdleTimeoutMs('serial')).toBeUndefined();
  });

  test('verify-macos job timeout-minutes stays strictly above UNSHARDED_PARALLEL_TIMEOUT_MS', () => {
    const verifyYaml = fs.readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'verify.yml'), 'utf-8');
    const start = verifyYaml.indexOf('\n  verify-macos:\n');
    expect(start).toBeGreaterThan(-1);
    const rest = verifyYaml.slice(start + 1);
    const next = rest.slice(1).search(/\n {2}[A-Za-z][\w-]*:\n/);
    const block = next === -1 ? rest : rest.slice(0, next + 1);
    const match = block.match(/^ {4}timeout-minutes:\s*(\d+)\s*$/m);
    expect(match).not.toBeNull();
    const jobTimeoutMs = Number(match![1]) * 60_000;
    expect(jobTimeoutMs).toBeGreaterThan(UNSHARDED_PARALLEL_TIMEOUT_MS);
  });
});

describe('runTestCi', () => {
  test('runs unsharded parallel pass with UNSHARDED_PARALLEL_TIMEOUT_MS + idle watchdog and serial pass with PASS_TIMEOUT_MS, returning 0 when both pass', async () => {
    const calls: string[][] = [];
    const bounds: number[] = [];
    const idleBounds: (number | undefined)[] = [];
    const logs: string[] = [];
    const code = await runTestCi(['--workers', '3', '--cap-env', 'MBA_JOB_WORKERS'], {
      env: { MBA_JOB_WORKERS: '2' },
      spawn: (cmd, timeoutMs, idleTimeoutMs) => {
        calls.push(cmd);
        bounds.push(timeoutMs);
        idleBounds.push(idleTimeoutMs);
        return 0;
      },
      log: (line) => logs.push(line),
      error: () => {},
    });
    expect(code).toBe(0);
    expect(calls).toEqual([buildParallelCommand(2), buildSerialCommand()]);
    expect(bounds).toEqual([UNSHARDED_PARALLEL_TIMEOUT_MS, PASS_TIMEOUT_MS]);
    expect(idleBounds).toEqual([UNSHARDED_PARALLEL_IDLE_TIMEOUT_MS, undefined]);
    expect(logs[0]).toContain('pass 1/2 (parallel=2)');
    expect(logs[1]).toContain('pass 2/2 (serial)');
  });

  test('propagates PASS_TIMEOUT_EXIT (124) when a pass stalls and skips the serial pass', async () => {
    const calls: string[][] = [];
    const code = await runTestCi(['--workers', '3'], {
      env: {},
      spawn: (cmd) => {
        calls.push(cmd);
        return PASS_TIMEOUT_EXIT;
      },
      log: () => {},
      error: () => {},
    });
    expect(code).toBe(PASS_TIMEOUT_EXIT);
    expect(PASS_TIMEOUT_EXIT).toBe(124);
    expect(calls).toEqual([buildParallelCommand(3)]);
  });

  test('fails fast when parallel pass exits non-zero and does not invoke serial pass', async () => {
    const calls: string[][] = [];
    const code = await runTestCi(['--workers', '4'], {
      env: {},
      spawn: (cmd) => {
        calls.push(cmd);
        return 1;
      },
      log: () => {},
      error: () => {},
    });
    expect(code).toBe(1);
    expect(calls).toEqual([buildParallelCommand(4)]);
  });

  test('returns serial pass exit code when parallel succeeds and serial fails', async () => {
    let n = 0;
    const code = await runTestCi(['--workers', '4'], {
      env: {},
      spawn: () => (++n === 1 ? 0 : 3),
      log: () => {},
      error: () => {},
    });
    expect(code).toBe(3);
    expect(n).toBe(2);
  });

  test('exits 2 on unknown flag or missing flag value', async () => {
    const errs: string[] = [];
    expect(await runTestCi(['--bogus'], { error: (l) => errs.push(l) })).toBe(2);
    expect(errs.at(-1)).toContain('--bogus');
    expect(await runTestCi(['--workers'], { error: (l) => errs.push(l) })).toBe(2);
    expect(await runTestCi(['--cap-env'], { error: (l) => errs.push(l) })).toBe(2);
    expect(await runTestCi(['--workers', '0'], { error: (l) => errs.push(l) })).toBe(2);
  });

  test.each([
    [['--pass', 'parallel', '--shard', '2/3'], [buildParallelCommand(DEFAULT_WORKERS, SERIAL_TEST_FILES, TEST_TIMEOUT_MS, '2/3')], [PASS_TIMEOUT_MS], [undefined]],
    [['--pass', 'parallel'], [buildParallelCommand(DEFAULT_WORKERS)], [UNSHARDED_PARALLEL_TIMEOUT_MS], [UNSHARDED_PARALLEL_IDLE_TIMEOUT_MS]],
    [['--pass', 'serial'], [buildSerialCommand()], [PASS_TIMEOUT_MS], [undefined]],
  ])('%j runs only that pass with its expected timeout bound', async (argv, expected, expectedBounds, expectedIdleBounds) => {
    const calls: string[][] = [];
    const bounds: number[] = [];
    const idleBounds: (number | undefined)[] = [];
    const code = await runTestCi(argv, {
      env: {},
      spawn: (cmd, timeoutMs, idleTimeoutMs) => {
        calls.push(cmd);
        bounds.push(timeoutMs);
        idleBounds.push(idleTimeoutMs);
        return 0;
      },
      log: () => {},
      error: () => {},
    });
    expect(code).toBe(0);
    expect(calls).toEqual(expected);
    expect(bounds).toEqual(expectedBounds);
    expect(idleBounds).toEqual(expectedIdleBounds);
  });

  // A shard that also ran, or silently dropped, the serial pass would leave files run twice or never.
  test.each([
    [['--shard', '1/2']],
    [['--pass', 'serial', '--shard', '1/2']],
    [['--pass', 'both']],
    [['--pass']],
    [['--pass', 'parallel', '--shard']],
    [['--pass', 'parallel', '--shard', '0/2']],
    [['--pass', 'parallel', '--shard', '3/2']],
    [['--pass', 'parallel', '--shard', '2']],
  ])('%j exits 2 and runs nothing', async (argv) => {
    const calls: string[][] = [];
    const errs: string[] = [];
    expect(await runTestCi(argv, { env: {}, spawn: (cmd) => (calls.push(cmd), 0), log: () => {}, error: (l) => errs.push(l) })).toBe(2);
    expect(calls).toEqual([]);
    expect(errs.join('\n')).toContain('Usage:');
  });

  test.skipIf(process.platform === 'win32')(
    'default spawn enforces idle watchdog on unsharded parallel pass and omits it on sharded passes (#4137)',
    async () => {
      const idleErrs: string[] = [];
      const idleCode = await runTestCi(['--pass', 'parallel'], {
        env: {},
        log: () => {},
        error: (line) => idleErrs.push(line),
        parallelCommand: () => ['sh', '-c', 'exec sleep 30'],
        timeoutMs: () => 10_000,
        idleTimeoutMs: (pass, shard) => (passIdleTimeoutMs(pass, shard) === undefined ? undefined : 300),
      });
      expect(idleCode).toBe(PASS_TIMEOUT_EXIT);
      expect(idleErrs[0]).toContain('produced no output for 300 ms');

      const shardedErrs: string[] = [];
      const shardedCode = await runTestCi(['--pass', 'parallel', '--shard', '1/2'], {
        env: {},
        log: () => {},
        error: (line) => shardedErrs.push(line),
        parallelCommand: () => ['sh', '-c', 'sleep 0.5'],
        timeoutMs: () => 10_000,
        idleTimeoutMs: (pass, shard) => (passIdleTimeoutMs(pass, shard) === undefined ? undefined : 300),
      });
      expect(shardedCode).toBe(0);
      expect(shardedErrs).toEqual([]);
    },
  );
});

describe('descendantPids', () => {
  test('walks the parent links from the root and ignores unrelated processes', () => {
    const rows = [
      { pid: 10, ppid: 1 },
      { pid: 11, ppid: 10 },
      { pid: 12, ppid: 11 },
      { pid: 20, ppid: 1 },
      { pid: 21, ppid: 20 },
    ];
    expect(descendantPids(rows, 10)).toEqual([10, 11, 12]);
  });
});

describe('wrapCommand and readRecordedExit', () => {
  test('a shell records the exit code, except on Windows', () => {
    expect(wrapCommand(['bun', 'test'], 'record', 'win32')).toEqual(['bun', 'test']);
    const wrapped = wrapCommand(['bun', 'test'], 'record', 'linux');
    expect(wrapped[0]).toBe('sh');
    expect(wrapped.slice(-3)).toEqual(['record', 'bun', 'test']);
  });

  test('only a complete record is an exit code', () => {
    expect(readRecordedExit('3\n')).toBe(3);
    expect(readRecordedExit('0\n')).toBe(0);
    for (const text of ['', '0', 'x\n', '\n']) expect(readRecordedExit(text), JSON.stringify(text)).toBeUndefined();
  });
});

/** Starts a real child whose `exit` event never reaches the caller. */
const deaf = ((...args: Parameters<typeof spawn>) => {
  const child = spawn(...args);
  const once = child.once.bind(child);
  child.once = ((event: string, listener: () => void) => (event === 'exit' ? child : once(event, listener))) as typeof child.once;
  return child;
}) as typeof spawn;

/** Like `deaf`, but returns only once the wrapper has recorded its exit code, so the bound starts after the record. */
const deafAfterRecord = ((file: string, args: string[], options: SpawnOptions) => {
  const child = deaf(file, args, options);
  const record = args[2];
  const deadline = Date.now() + 10_000;
  while (!fs.existsSync(record) || readRecordedExit(fs.readFileSync(record, 'utf8')) === undefined) {
    if (Date.now() > deadline) throw new Error(`no exit code recorded in ${record}`);
  }
  return child;
}) as typeof spawn;

describe.skipIf(process.platform === 'win32')('spawnBounded', () => {
  test('a lost exit event still returns the real exit code, long before the bound', async () => {
    for (const code of [3, 0]) {
      const errs: string[] = [];
      const began = Date.now();
      const got = await spawnBounded(['sh', '-c', `exit ${code}`], 10_000, (l) => errs.push(l), { start: deaf, pollMs: 50, lostGraceMs: 50 });
      expect(got).toBe(code);
      expect(Date.now() - began).toBeLessThan(5_000);
      expect(errs).toHaveLength(1);
      expect(errs[0]).toMatch(new RegExp(`exit event was lost \\(pid \\d+\\): its recorded exit code is ${code}$`));
    }
  });

  test('a lost exit event with no recorded code fails the pass and says so', async () => {
    const errs: string[] = [];
    const code = await spawnBounded(['sh', '-c', 'kill -9 $PPID'], 10_000, (l) => errs.push(l), { start: deaf, pollMs: 50, lostGraceMs: 50 });
    expect(code).toBe(1);
    expect(errs).toHaveLength(1);
    expect(errs[0]).toMatch(/exit event was lost \(pid \d+\): no exit code was recorded/);
  });

  test('a code recorded before the bound wins over the stall', async () => {
    const errs: string[] = [];
    expect(await spawnBounded(['sh', '-c', 'exit 3'], 50, (l) => errs.push(l), { start: deafAfterRecord, pollMs: 60_000 })).toBe(3);
    expect(errs.join('\n')).not.toContain('still running');
  }, 15_000);

  test('a command that outlives several polls is not declared ended', async () => {
    expect(await spawnBounded(['sh', '-c', 'sleep 0.5; exit 3'], 10_000, () => {}, { start: deaf, pollMs: 50, lostGraceMs: 50 })).toBe(3);
  });

  test.each([
    ['delivered', spawn],
    ['lost', deaf],
  ])('a wrapper that dies alone leaves nothing running, its exit event %s', async (_, start) => {
    const marker = `test-ci-orphan-${process.pid}-${Date.now()}`;
    const running = (): boolean => Bun.spawnSync(['ps', '-eo', 'args'], { stdout: 'pipe' }).stdout.toString().includes(`sleep 30 ${marker}`);
    const script = `perl -e 'setpgrp(0, 0); sleep 30' ${marker} & perl -e 'sleep 30' ${marker} & sleep 0.3; kill -9 $PPID; wait`;
    const errs: string[] = [];
    const done = spawnBounded(['sh', '-c', script], 10_000, (l) => errs.push(l), { start, pollMs: 50, lostGraceMs: 50 });
    // Reading the table in a loop keeps this process busy, so nothing is killed before the two were seen.
    const until = (wanted: boolean): boolean => {
      const end = Date.now() + 5_000;
      while (running() !== wanted) if (Date.now() > end) return false;
      return true;
    };
    expect(until(true)).toBe(true);
    expect(await done).toBe(1);
    // A killed process leaves the table a moment after the signal.
    expect(until(false)).toBe(true);
    expect(errs[0]).toMatch(/^\[test-ci\] the pass died before its command did, killing what it left: pid \d+/);
  }, 15_000);

  test('a pass that ends on its own keeps what it left running', async () => {
    const dir = makeTempDir('test-ci-left-');
    const pidFile = path.join(dir, 'pid');
    const errs: string[] = [];
    try {
      expect(await spawnBounded(['sh', '-c', 'sleep 30 & echo $! > "$0"', pidFile], 10_000, (l) => errs.push(l))).toBe(0);
      const left = Number(fs.readFileSync(pidFile, 'utf8'));
      // Throws when the process is gone.
      process.kill(left, 'SIGKILL');
      expect(errs).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('the arguments reach the command unchanged', async () => {
    expect(await spawnBounded(['sh', '-c', 'test "$1" = "a  b" && test "$#" = 1', 'x', 'a  b'], 10_000)).toBe(0);
  });

  test('returns the pass exit code when it finishes inside the bound', async () => {
    // Printed as it comes, so a hang after the stall report still leaves the report in the job log.
    expect(await spawnBounded(['sh', '-c', 'exit 3'], 10_000, console.error)).toBe(3);
  });

  test('a killed pass whose exit event never comes is given up after the grace', async () => {
    const errs: string[] = [];
    const code = await spawnBounded(['sh', '-c', 'exec sleep 30'], 100, (l) => errs.push(l), { start: deaf, graceMs: 100 });
    expect(code).toBe(PASS_TIMEOUT_EXIT);
    expect(errs.at(-1)).toMatch(/^\[test-ci\] no exit event 100 ms after the kill, giving up on pid \d+$/);
  });

  test('kills a stalled pass and every descendant, including one in a process group of its own', async () => {
    const marker = `test-ci-stall-${process.pid}-${Date.now()}`;
    const errs: string[] = [];
    // The perl grandchild stands in for a bun test worker: it leads its own process group, so killing the pass's
    // group alone would leave it running. perl rather than setsid(1), which macOS lacks.
    const stuck = `perl -e 'setpgrp(0, 0); sleep 30' ${marker}`;
    const code = await spawnBounded(['sh', '-c', `${stuck} & wait`], 300, (l) => errs.push(l));
    expect(code).toBe(PASS_TIMEOUT_EXIT);
    expect(errs[0]).toContain('still running after 300 ms');
    expect(errs[1]).toMatch(/descendants \d+ \d+ \d+:/);
    expect(errs[1]).toContain(`perl -e setpgrp(0, 0); sleep 30 ${marker}`);
    if (process.platform === 'linux') expect(errs[1]).toMatch(/thread \d+ \S+ state \w/);
    const left = Bun.spawnSync(['ps', '-eo', 'args'], { stdout: 'pipe' }).stdout.toString();
    expect(left).not.toContain(`sleep 30 ${marker}`);
  });

  test('kills the descendants of a stalled pass whose group is ended but not yet reaped, which macOS answers with EPERM', async () => {
    const marker = `test-ci-eperm-${process.pid}-${Date.now()}`;
    const kill = process.kill.bind(process);
    const refused = spyOn(process, 'kill').mockImplementation((pid, signal) => {
      if (pid < 0) throw Object.assign(new Error('kill EPERM'), { code: 'EPERM' });
      return kill(pid, signal);
    });
    try {
      expect(await spawnBounded(['sh', '-c', `perl -e 'sleep 30' ${marker} & wait`], 300, () => {})).toBe(PASS_TIMEOUT_EXIT);
    } finally {
      refused.mockRestore();
    }
    expect(Bun.spawnSync(['ps', '-eo', 'args'], { stdout: 'pipe' }).stdout.toString()).not.toContain(marker);
  });

  test('returns 1 with a named error when the command cannot start', async () => {
    const errs: string[] = [];
    expect(await spawnBounded([`no-such-command-${process.pid}`], 10_000, (l) => errs.push(l))).toBe(1);
    expect(errs[0]).toContain('could not run');
  });

  test('slow-but-active pass printing only to stdout survives past idleTimeoutMs (#4137)', async () => {
    const errs: string[] = [];
    let out = '';
    let err = '';
    const script = 'for i in 1 2 3 4 5 6; do echo "out-$i"; sleep 0.15; done';
    const code = await spawnBounded(['sh', '-c', script], 10_000, (l) => errs.push(l), {
      idleTimeoutMs: 600,
      stdout: { write: (chunk: Uint8Array | string) => ((out += chunk.toString()), true) },
      stderr: { write: (chunk: Uint8Array | string) => ((err += chunk.toString()), true) },
    });
    expect(code).toBe(0);
    expect(errs).toEqual([]);
    expect(out).toContain('out-1');
    expect(out).toContain('out-6');
    expect(err).toBe('');
  });

  test('slow-but-active pass printing only to stderr survives past idleTimeoutMs (#4137)', async () => {
    const errs: string[] = [];
    let out = '';
    let err = '';
    const script = 'for i in 1 2 3 4 5 6; do echo "err-$i" >&2; sleep 0.15; done';
    const code = await spawnBounded(['sh', '-c', script], 10_000, (l) => errs.push(l), {
      idleTimeoutMs: 600,
      stdout: { write: (chunk: Uint8Array | string) => ((out += chunk.toString()), true) },
      stderr: { write: (chunk: Uint8Array | string) => ((err += chunk.toString()), true) },
    });
    expect(code).toBe(0);
    expect(errs).toEqual([]);
    expect(out).toBe('');
    expect(err).toContain('err-1');
    expect(err).toContain('err-6');
  });

  test('silent pass is killed at idleTimeoutMs with PASS_TIMEOUT_EXIT and cleans up descendants (#4137)', async () => {
    const marker = `test-ci-idle-${process.pid}-${Date.now()}`;
    const errs: string[] = [];
    const stuck = `perl -e 'setpgrp(0, 0); sleep 30' ${marker}`;
    const code = await spawnBounded(['sh', '-c', `${stuck} & wait`], 10_000, (l) => errs.push(l), {
      idleTimeoutMs: 300,
      stdout: { write: () => true },
      stderr: { write: () => true },
    });
    expect(code).toBe(PASS_TIMEOUT_EXIT);
    expect(errs[0]).toContain('produced no output for 300 ms');
    expect(errs[1]).toContain(`perl -e setpgrp(0, 0); sleep 30 ${marker}`);
    const left = Bun.spawnSync(['ps', '-eo', 'args'], { stdout: 'pipe' }).stdout.toString();
    expect(left).not.toContain(`sleep 30 ${marker}`);
  });

  test('pass that prints output and then goes silent is killed at idleTimeoutMs with PASS_TIMEOUT_EXIT (#4137)', async () => {
    const errs: string[] = [];
    let out = '';
    const began = Date.now();
    const code = await spawnBounded(['sh', '-c', 'echo "header line"; sleep 3'], 10_000, (l) => errs.push(l), {
      idleTimeoutMs: 400,
      stdout: { write: (chunk: Uint8Array | string) => ((out += chunk.toString()), true) },
      stderr: { write: () => true },
    });
    expect(code).toBe(PASS_TIMEOUT_EXIT);
    expect(out).toContain('header line');
    expect(errs[0]).toContain('produced no output for 400 ms');
    expect(Date.now() - began).toBeLessThan(2_500);
  });

  test('noisy-forever pass is still killed at the wall-clock upper bound with PASS_TIMEOUT_EXIT (#4137)', async () => {
    const errs: string[] = [];
    const script = 'while true; do echo tick; sleep 0.05; done';
    const code = await spawnBounded(['sh', '-c', script], 900, (l) => errs.push(l), {
      idleTimeoutMs: 600,
      stdout: { write: () => true },
      stderr: { write: () => true },
    });
    expect(code).toBe(PASS_TIMEOUT_EXIT);
    expect(errs[0]).toContain('still running after 900 ms');
    expect(errs[0]).not.toContain('produced no output');
  });
});

describe('SERIAL_TEST_FILES repo invariants (#2550)', () => {
  test('every declared serial test file exists on disk', () => {
    expect(SERIAL_TEST_FILES.length).toBeGreaterThan(0);
    for (const rel of SERIAL_TEST_FILES) {
      expect(fs.existsSync(path.join(REPO_ROOT, rel)), rel).toBe(true);
    }
  });

  test('every test file spawning scripts/build.ts or scripts/verify.ts in-place is isolated in SERIAL_TEST_FILES', () => {
    const glob = new Bun.Glob('**/*.test.ts');
    const serialSet = new Set(SERIAL_TEST_FILES);
    const missing: string[] = [];
    for (const rel of glob.scanSync({ cwd: REPO_ROOT })) {
      const posix = rel.split(path.sep).join('/');
      if (posix.startsWith('node_modules/') || posix.includes('/node_modules/') || posix === 'scripts/lib/test-ci.test.ts') continue;
      const content = fs.readFileSync(path.join(REPO_ROOT, posix), 'utf-8');
      const spawnsBuild = /spawn(?:Sync)?\s*\([\s\S]{0,160}scripts\/build\.ts/.test(content);
      const spawnsVerify = /spawn(?:Sync)?\s*\([\s\S]{0,160}(?:scripts\/verify\.ts|verifyScriptPath)/.test(content);
      if ((spawnsBuild || spawnsVerify) && !serialSet.has(posix)) {
        missing.push(posix);
      }
    }
    expect(missing).toEqual([]);
  });
});

describe('Verify workflow parallel test and CI_SKIP_E2E_FALSIFIABLE wiring (#2550)', () => {
  const verifyYaml = fs.readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'verify.yml'), 'utf-8');
  const falsifiableYaml = fs.readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'e2e-falsifiable.yml'), 'utf-8');
  const pkgJson = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf-8')) as {
    scripts: Record<string, string>;
  };

  const jobBlock = (yaml: string, job: string): string => {
    const start = yaml.indexOf(`\n  ${job}:\n`);
    expect(start, job).toBeGreaterThan(-1);
    const rest = yaml.slice(start + 1);
    const next = rest.slice(1).search(/\n {2}[A-Za-z][\w-]*:\n/);
    const block = next === -1 ? rest : rest.slice(0, next + 1);
    return block.split(/\n\n+ {2}#/)[0];
  };

  test('test-ubuntu runs every shard of the parallel pass, verify runs the serial pass, and the required aggregate needs both', () => {
    const shards = jobBlock(verifyYaml, 'test-ubuntu');
    const listed = shards.match(/^ {8}shard: \[([\d, ]+)\]$/m)?.[1].split(',').map(Number) ?? [];
    const total = Number(shards.match(/--pass parallel --shard \$\{\{ matrix\.shard \}\}\/(\d+) --workers 4$/m)?.[1]);
    expect(total).toBeGreaterThan(1);
    expect(listed).toEqual(Array.from({ length: total }, (_, i) => i + 1));
    expect(shards).toContain('CI_SKIP_E2E_FALSIFIABLE: "1"');
    // One marker for all shards would let a green shard skip a red one on the same tree.
    expect(shards.match(/^ {10}job: tests-\$\{\{ matrix\.shard \}\}$/gm)).toHaveLength(2);
    expect(shards).not.toMatch(/bun run build|actions\/build-and-verify/);

    expect(jobBlock(verifyYaml, 'verify')).toContain('run: bun run scripts/lib/test-ci.ts --pass serial');

    const aggregate = jobBlock(verifyYaml, 'protocol-conformance');
    expect(aggregate).toContain('needs: [verify, test-ubuntu, claude-plugin-validate]');
    expect(aggregate).toContain('[ "${{ needs.test-ubuntu.result }}" != "success" ]');
  });

  test('verify-macos runs scripts/lib/test-ci.ts --workers 3 --cap-env MBA_JOB_WORKERS with CI_SKIP_E2E_FALSIFIABLE=1', () => {
    const block = jobBlock(verifyYaml, 'verify-macos');
    expect(block).toContain('run: bun run scripts/lib/test-ci.ts --workers 3 --cap-env MBA_JOB_WORKERS');
    expect(block).toContain('CI_SKIP_E2E_FALSIFIABLE: "1"');
  });

  test('e2e-falsifiable.yml and local package.json test script never set CI_SKIP_E2E_FALSIFIABLE', () => {
    expect(falsifiableYaml).not.toContain('CI_SKIP_E2E_FALSIFIABLE');
    expect(falsifiableYaml).toContain('bun run scripts/e2e-inventory.ts --prove-falsifiable');
    expect(pkgJson.scripts.test).toBe('bun test --timeout 60000');
  });

  test('scripts/e2e.test.ts skips --prove-falsifiable only when CI_SKIP_E2E_FALSIFIABLE=1', () => {
    const skipped = Bun.spawnSync(
      ['bun', 'test', 'scripts/e2e.test.ts', '-t', 'every committed tag is shown by its golden'],
      { cwd: REPO_ROOT, env: { ...process.env, CI_SKIP_E2E_FALSIFIABLE: '1' }, stdout: 'pipe', stderr: 'pipe' },
    );
    expect(skipped.exitCode).toBe(0);
    const output = `${skipped.stdout.toString('utf-8')}\n${skipped.stderr.toString('utf-8')}`;
    expect(output).toContain('1 skip');
    expect(output).toContain('0 pass');
  });
});
