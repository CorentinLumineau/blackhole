import { describe, expect, test } from 'bun:test';
import { PassThrough } from 'node:stream';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { makeTempDir } from './fs.ts';
import { PASS_TIMEOUT_EXIT, spawnBounded } from './test-ci.process.ts';
import { attachIdleWatchdog, POST_EXIT_DRAIN_TIMEOUT_MS, writeAllSync } from './test-ci.watchdog.ts';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');

describe('writeAllSync', () => {
  test('loops over partial writes and retries EINTR, EAGAIN, and EWOULDBLOCK until every byte is written', () => {
    const received: Buffer[] = [];
    const sleeps: number[] = [];
    let step = 0;
    const writeSync = (_fd: number, buf: Uint8Array, offset: number, length: number): number => {
      step += 1;
      if (step === 1) {
        const err = Object.assign(new Error('interrupted'), { code: 'EINTR' });
        throw err;
      }
      if (step === 2) {
        const err = Object.assign(new Error('try again'), { code: 'EAGAIN' });
        throw err;
      }
      if (step === 3) {
        const err = Object.assign(new Error('would block'), { code: 'EWOULDBLOCK' });
        throw err;
      }
      const take = Math.min(3, length);
      received.push(Buffer.from(buf.subarray(offset, offset + take)));
      return take;
    };

    writeAllSync(1, 'hello world!', { writeSync, sleepSync: (ms) => sleeps.push(ms) });
    expect(Buffer.concat(received).toString('utf8')).toBe('hello world!');
    expect(sleeps).toEqual([1, 1]);
  });

  test('propagates non-retryable write errors and rejects zero-byte writes', () => {
    expect(() =>
      writeAllSync(1, 'abc', {
        writeSync: () => {
          throw Object.assign(new Error('broken pipe'), { code: 'EPIPE' });
        },
      }),
    ).toThrow(/broken pipe/);

    expect(() => writeAllSync(1, 'abc', { writeSync: () => 0 })).toThrow(/zero-byte write/);
  });
});

describe('attachIdleWatchdog', () => {
  test('reports stream read errors through error() instead of swallowing them', async () => {
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const errs: string[] = [];
    const watchdog = attachIdleWatchdog({ stdout, stderr }, {
      idleTimeoutMs: 5_000,
      stdout: { write: () => {} },
      stderr: { write: () => {} },
      error: (line) => errs.push(line),
    });
    stdout.emit('error', new Error('read EIO'));
    stderr.end();
    await watchdog.drain();
    expect(errs).toEqual(['[test-ci] stdout stream error: read EIO']);
  });

  test('catches sink write errors, reports them via error(), and avoids crashing on subsequent chunks', async () => {
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const errs: string[] = [];
    let calls = 0;
    const watchdog = attachIdleWatchdog({ stdout, stderr }, {
      idleTimeoutMs: 5_000,
      stdout: {
        write: () => {
          calls += 1;
          throw new Error('write EPIPE');
        },
      },
      stderr: { write: () => {} },
      error: (line) => errs.push(line),
    });
    stdout.write('first\n');
    stdout.write('second\n');
    stdout.end();
    stderr.end();
    await watchdog.drain();
    expect(calls).toBe(1);
    expect(errs).toEqual(['[test-ci] stdout write error: write EPIPE']);
  });

  test('never references process.stdout or process.stderr in test-ci.process.ts or test-ci.watchdog.ts', () => {
    for (const rel of ['scripts/lib/test-ci.process.ts', 'scripts/lib/test-ci.watchdog.ts']) {
      const source = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
      const codeOnly = source.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
      expect(codeOnly, rel).not.toMatch(/\bprocess\.std(?:out|err)\b/);
    }
  });

  test('re-arms the idle timer after output so silence following output resolves idle', async () => {
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    let out = '';
    const watchdog = attachIdleWatchdog({ stdout, stderr }, {
      idleTimeoutMs: 80,
      stdout: { write: (chunk) => (out += chunk.toString()) },
      stderr: { write: () => {} },
      error: () => {},
    });
    stdout.write('header line\n');
    const result = await Promise.race([
      watchdog.idle,
      new Promise<'hung'>((resolve) => setTimeout(() => resolve('hung'), 1_000)),
    ]);
    watchdog.destroy();
    expect(out).toBe('header line\n');
    expect(result).toBe('idle');
  });

  test('enforces maxDurationMs inside the data handler when slow synchronous writes starve setTimeout', async () => {
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    let clock = 1_000;
    let writes = 0;
    const watchdog = attachIdleWatchdog({ stdout, stderr }, {
      idleTimeoutMs: 5_000,
      maxDurationMs: 150,
      now: () => clock,
      stdout: {
        write: () => {
          writes += 1;
          clock += 50;
        },
      },
      stderr: { write: () => {} },
      error: () => {},
    });
    for (let i = 0; i < 10; i += 1) stdout.write(`chunk-${i}\n`);
    const result = await Promise.race([
      watchdog.idle,
      new Promise<'hung'>((resolve) => setTimeout(() => resolve('hung'), 1_000)),
    ]);
    expect(result).toBe('stalled');
    expect(writes).toBe(3);
    expect(stdout.isPaused()).toBe(true);
    watchdog.destroy();
  });

  test('enforces drainTimeoutMs inside the data handler and logs truncation when open streams are cut off', async () => {
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    let clock = 1_000;
    let writes = 0;
    const errs: string[] = [];
    const watchdog = attachIdleWatchdog({ stdout, stderr }, {
      idleTimeoutMs: 5_000,
      drainTimeoutMs: 150,
      now: () => clock,
      stdout: {
        write: () => {
          writes += 1;
          clock += 50;
        },
      },
      stderr: { write: () => {} },
      error: (line) => errs.push(line),
    });
    const draining = watchdog.drain();
    for (let i = 0; i < 10; i += 1) stdout.write(`chunk-${i}\n`);
    await draining;
    expect(writes).toBe(3);
    expect(errs).toEqual([
      '[test-ci] post-exit drain timed out after 150 ms, closing open streams (output may be truncated)',
    ]);
  });

  test('defaults drainTimeoutMs to POST_EXIT_DRAIN_TIMEOUT_MS (5,000 ms) when omitted', async () => {
    expect(POST_EXIT_DRAIN_TIMEOUT_MS).toBe(5_000);
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    let clock = 1_000;
    const errs: string[] = [];
    const watchdog = attachIdleWatchdog({ stdout, stderr }, {
      idleTimeoutMs: 5_000,
      now: () => clock,
      stdout: {
        write: () => {
          clock += POST_EXIT_DRAIN_TIMEOUT_MS;
        },
      },
      stderr: { write: () => {} },
      error: (line) => errs.push(line),
    });
    const draining = watchdog.drain();
    stdout.write('chunk-0\n');
    stdout.write('chunk-1\n');
    await draining;
    expect(errs).toEqual([
      `[test-ci] post-exit drain timed out after ${POST_EXIT_DRAIN_TIMEOUT_MS} ms, closing open streams (output may be truncated)`,
    ]);
  });
});

describe.skipIf(process.platform === 'win32')('sync fd forwarding under slow downstream readers (#4137)', () => {
  const runPipedSeq = (withWatchdog: boolean): { status: number | null; lines: number; stderr: string } => {
    const runner = withWatchdog
      ? `import { spawnBounded } from './scripts/lib/test-ci.process.ts'; process.exit(await spawnBounded(['seq', '200000'], 30_000, console.error, { idleTimeoutMs: 10_000 }));`
      : `import { spawnBounded } from './scripts/lib/test-ci.process.ts'; process.exit(await spawnBounded(['seq', '200000'], 30_000));`;
    // Python slow reader sleeps before starting and pauses between small reads to fill the pipe
    // buffer and exercise both non-blocking regressions and post-exit drain truncation.
    const slowReader = [
      'import sys, time',
      'time.sleep(0.15)',
      'lines = 0',
      'while True:',
      '    chunk = sys.stdin.buffer.read(8192)',
      '    if not chunk: break',
      '    lines += chunk.count(b"\\n")',
      '    time.sleep(0.002)',
      'print(lines)',
    ].join('\n');
    const dir = makeTempDir('test-ci-pipe-');
    try {
      const codeFile = path.join(dir, 'code');
      const res = spawnSync(
        'sh',
        [
          '-c',
          '{ bun -e "$1"; printf "%s" "$?" > "$3"; } | python3 -c "$2"',
          '_',
          runner,
          slowReader,
          codeFile,
        ],
        { cwd: REPO_ROOT, encoding: 'utf8', timeout: 30_000 },
      );
      const upstreamCode = Number.parseInt(fs.readFileSync(codeFile, 'utf8'), 10);
      expect(res.status).toBe(0);
      return {
        status: upstreamCode,
        lines: Number.parseInt(res.stdout.trim(), 10),
        stderr: res.stderr,
      };
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };

  test('delivers all 200,000 lines with exit 0 through a slow reader when idleTimeoutMs is set', () => {
    const res = runPipedSeq(true);
    expect(res.status).toBe(0);
    expect(res.lines).toBe(200_000);
    expect(res.stderr).toBe('');
  }, 30_000);

  test('delivers all 200,000 lines with exit 0 through a slow reader when idleTimeoutMs is omitted', () => {
    const res = runPipedSeq(false);
    expect(res.status).toBe(0);
    expect(res.lines).toBe(200_000);
    expect(res.stderr).toBe('');
  }, 30_000);

  /** Kills a background process whose PID was written to `pidFile`, ignoring missing files or exited processes. */
  const killPidFile = (pidFile: string): void => {
    if (!fs.existsSync(pidFile)) return;
    const pid = Number(fs.readFileSync(pidFile, 'utf8').trim());
    if (!Number.isInteger(pid) || pid <= 0) return;
    try {
      process.kill(pid, 'SIGKILL');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ESRCH') throw err;
    }
  };

  test('does not hang after exit when a detached grandchild holds piped stdio open', async () => {
    const dir = makeTempDir('test-ci-bg-');
    const pidFile = path.join(dir, 'pid');
    const errs: string[] = [];
    const began = Date.now();
    try {
      const code = await spawnBounded(['sh', '-c', 'sleep 30 & echo $! > "$0"', pidFile], 10_000, (l) => errs.push(l), {
        idleTimeoutMs: 5_000,
        drainTimeoutMs: 500,
        stdout: { write: () => {} },
        stderr: { write: () => {} },
      });
      expect(code).toBe(0);
      expect(errs).toEqual([
        '[test-ci] post-exit drain timed out after 500 ms, closing open streams (output may be truncated)',
      ]);
      expect(Date.now() - began).toBeLessThan(3_000);
    } finally {
      killPidFile(pidFile);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('returns the parent exit code within the fixed drain deadline even when a leftover grandchild keeps printing', async () => {
    const dir = makeTempDir('test-ci-noisy-bg-');
    const pidFile = path.join(dir, 'pid');
    const errs: string[] = [];
    const chunks: string[] = [];
    const began = Date.now();
    try {
      const script =
        'perl -e \'$|=1; for (1..200) { print "noisy\\n"; select(undef,undef,undef,0.05); }\' & echo $! > "$0"; exit 7';
      const code = await spawnBounded(['sh', '-c', script, pidFile], 10_000, (l) => errs.push(l), {
        idleTimeoutMs: 5_000,
        drainTimeoutMs: 500,
        stdout: { write: (chunk) => chunks.push(chunk.toString()) },
        stderr: { write: () => {} },
      });
      const elapsed = Date.now() - began;
      expect(code).toBe(7);
      expect(errs).toEqual([
        '[test-ci] post-exit drain timed out after 500 ms, closing open streams (output may be truncated)',
      ]);
      expect(chunks.join('')).toContain('noisy');
      expect(elapsed).toBeLessThan(1_500);
    } finally {
      killPidFile(pidFile);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('post-exit drain captures late output emitted shortly after the parent exits', async () => {
    const errs: string[] = [];
    let out = '';
    const code = await spawnBounded(
      ['sh', '-c', '(sleep 0.1; echo late) & echo done'],
      10_000,
      (l) => errs.push(l),
      {
        idleTimeoutMs: 5_000,
        drainTimeoutMs: 500,
        stdout: { write: (chunk) => (out += chunk.toString()) },
        stderr: { write: () => {} },
      },
    );
    expect(code).toBe(0);
    expect(errs).toEqual([]);
    expect(out).toContain('done');
    expect(out).toContain('late');
  });

  /** Blocks the event loop synchronously to mirror a slow `fs.writeSync` without burning CPU. */
  const slowWrite = (ms: number): void => {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  };

  test('delivers every line including the last line when a healthy pass exits while paused on a slow sink', async () => {
    const errs: string[] = [];
    let out = '';
    const code = await spawnBounded(
      ['perl', '-e', '$|=1; for (1..8) { print "line-$_:" . ("x" x 8192) . "\\n"; }'],
      10_000,
      (l) => errs.push(l),
      {
        idleTimeoutMs: 5_000,
        drainTimeoutMs: 2_000,
        stdout: {
          write: (chunk) => {
            slowWrite(15);
            out += chunk.toString();
          },
        },
        stderr: { write: () => {} },
      },
    );
    expect(code).toBe(0);
    expect(errs).toEqual([]);
    const lines = out.trimEnd().split('\n');
    expect(lines).toHaveLength(8);
    expect(lines[0]).toStartWith('line-1:');
    expect(lines[7]).toStartWith('line-8:');
  });

  test('enforces the upper-bound timeout on time when flooded output hits a slow synchronous sink', async () => {
    const errs: string[] = [];
    const began = Date.now();
    const code = await spawnBounded(
      ['perl', '-e', '$|=1; my $end = time + 4; print "y" x 8192 while time < $end'],
      400,
      (l) => errs.push(l),
      {
        idleTimeoutMs: 5_000,
        stdout: { write: () => slowWrite(50) },
        stderr: { write: () => {} },
      },
    );
    const elapsed = Date.now() - began;
    expect(code).toBe(PASS_TIMEOUT_EXIT);
    expect(errs[0]).toContain('still running after 400 ms');
    expect(elapsed).toBeLessThan(1_300);
  });

  test('enforces the post-exit drain deadline on time when a leftover flooder hits a slow synchronous sink', async () => {
    const dir = makeTempDir('test-ci-flood-bg-');
    const pidFile = path.join(dir, 'pid');
    const errs: string[] = [];
    const began = Date.now();
    try {
      const script = 'perl -e \'$|=1; my $end = time + 4; print "y" x 8192 while time < $end\' & echo $! > "$0"; exit 7';
      const code = await spawnBounded(['sh', '-c', script, pidFile], 10_000, (l) => errs.push(l), {
        idleTimeoutMs: 5_000,
        drainTimeoutMs: 250,
        stdout: { write: () => slowWrite(50) },
        stderr: { write: () => {} },
      });
      const elapsed = Date.now() - began;
      expect(code).toBe(7);
      expect(errs).toEqual([
        '[test-ci] post-exit drain timed out after 250 ms, closing open streams (output may be truncated)',
      ]);
      expect(elapsed).toBeLessThan(1_000);
    } finally {
      killPidFile(pidFile);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
