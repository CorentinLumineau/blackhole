import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import * as childProcess from 'child_process';
import { EventEmitter } from 'events';
import {
  DEFAULT_GH_CONCURRENCY,
  getGhConcurrencyLimit,
  runGh,
  runGhApi,
  runGhApiAsync,
  runGhApiJsonAsync,
  runGhApiRestJson,
  runGhApiRestJsonAsync,
  runGhApiTextAsync,
  runGhAsync,
  runGhJsonAsync,
  runGhTextAsync,
  setGhConcurrencyLimit,
} from './cli.ts';
import { DEFAULT_FORGE_CLI_TIMEOUT_MS, FORGE_CLI_MAX_BUFFER, resolveForgeTimeoutMs } from './spawn.ts';

/**
 * A minimal `child_process.spawnSync` return value shaped for the mocks below — status/stdout/
 * stderr are the only fields any of these tests vary; `pid`/`output`/`signal` are constant
 * filler `spawnSync` always returns but this suite never asserts on.
 */
function mockSpawnResult(
  stdout: string,
  status: number,
  stderr = '',
): ReturnType<typeof childProcess.spawnSync> {
  return {
    status,
    stdout,
    stderr,
    pid: 1,
    output: [],
    signal: null,
  } as unknown as ReturnType<typeof childProcess.spawnSync>;
}

describe('cli (gh)', () => {
  let spawnSyncSpy: ReturnType<typeof spyOn<typeof childProcess, 'spawnSync'>>;

  afterEach(() => {
    spawnSyncSpy?.mockRestore();
  });

  test('runGh appends --repo when options.repo is given and --repo is absent', () => {
    spawnSyncSpy = spyOn(childProcess, 'spawnSync').mockReturnValue(mockSpawnResult('ok', 0));

    runGh(['pr', 'view', '5'], { repo: 'owner/repo' });

    expect(spawnSyncSpy).toHaveBeenCalledWith(
      'gh',
      ['pr', 'view', '5', '--repo', 'owner/repo'],
      { encoding: 'utf-8', maxBuffer: FORGE_CLI_MAX_BUFFER, timeout: DEFAULT_FORGE_CLI_TIMEOUT_MS, env: process.env },
    );
  });

  test('runGh forwards options.cwd when given and omits it otherwise', () => {
    spawnSyncSpy = spyOn(childProcess, 'spawnSync').mockReturnValue(mockSpawnResult('ok', 0));

    runGh(['release', 'view', 'v1.0.0'], { cwd: '/wt' });

    expect(spawnSyncSpy).toHaveBeenCalledWith(
      'gh',
      ['release', 'view', 'v1.0.0'],
      { encoding: 'utf-8', maxBuffer: FORGE_CLI_MAX_BUFFER, cwd: '/wt', timeout: DEFAULT_FORGE_CLI_TIMEOUT_MS, env: process.env },
    );
  });

  test('runGh does not duplicate --repo when the caller already supplied it', () => {
    spawnSyncSpy = spyOn(childProcess, 'spawnSync').mockReturnValue(mockSpawnResult('ok', 0));

    runGh(['pr', 'view', '5', '--repo', 'other/repo'], { repo: 'owner/repo' });

    expect(spawnSyncSpy).toHaveBeenCalledWith(
      'gh',
      ['pr', 'view', '5', '--repo', 'other/repo'],
      { encoding: 'utf-8', maxBuffer: FORGE_CLI_MAX_BUFFER, timeout: DEFAULT_FORGE_CLI_TIMEOUT_MS, env: process.env },
    );
  });

  test('runGh omits --repo entirely when no options are given', () => {
    spawnSyncSpy = spyOn(childProcess, 'spawnSync').mockReturnValue(mockSpawnResult('ok', 0));

    runGh(['auth', 'status']);

    expect(spawnSyncSpy).toHaveBeenCalledWith('gh', ['auth', 'status'], { encoding: 'utf-8', maxBuffer: FORGE_CLI_MAX_BUFFER, timeout: DEFAULT_FORGE_CLI_TIMEOUT_MS, env: process.env });
  });

  test('runGh passes options.env to the spawn, merged over the process env, never into args', () => {
    spawnSyncSpy = spyOn(childProcess, 'spawnSync').mockReturnValue(mockSpawnResult('ok', 0));

    runGh(['api', 'user'], { env: { GH_TOKEN: 'fake-owner-token' } });

    const [, args, opts] = spawnSyncSpy.mock.calls[0] as unknown as [string, string[], { env: Record<string, string> }];
    expect(opts.env.GH_TOKEN).toBe('fake-owner-token');
    expect(opts.env.PATH).toBe(process.env.PATH);
    expect(args.some((a) => a.includes('fake-owner-token'))).toBe(false);
  });

  test('runGhApi forwards options.env and keeps the body on stdin', () => {
    spawnSyncSpy = spyOn(childProcess, 'spawnSync').mockReturnValue(mockSpawnResult('{}', 0));

    runGhApi('POST', 'repos/o/r/issues/1/labels', { labels: ['x'] }, { env: { GH_TOKEN: 'fake-owner-token' } });

    const [, args, opts] = spawnSyncSpy.mock.calls[0] as unknown as [string, string[], { env: Record<string, string>; input: string }];
    expect(opts.env.GH_TOKEN).toBe('fake-owner-token');
    expect(opts.input).toBe('{"labels":["x"]}');
    expect(args.some((a) => a.includes('fake-owner-token'))).toBe(false);
  });

  test('runGh surfaces an ENOENT error untouched on the raw result', () => {
    const enoent = Object.assign(new Error('spawnSync gh ENOENT'), { code: 'ENOENT' });
    spawnSyncSpy = spyOn(childProcess, 'spawnSync').mockReturnValue({
      status: null,
      stdout: null,
      stderr: null,
      error: enoent,
      pid: 0,
      output: [],
      signal: null,
    } as unknown as ReturnType<typeof childProcess.spawnSync>);

    const result = runGh(['auth', 'status']);

    expect(result.status).toBeNull();
    expect(result.error).toBe(enoent);
    expect(result.error?.code).toBe('ENOENT');
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe('');
  });

  test('runGh applies the default timeout when the caller omits timeoutMs, and an explicit one wins', () => {
    spawnSyncSpy = spyOn(childProcess, 'spawnSync').mockReturnValue(mockSpawnResult('ok', 0));

    runGh(['auth', 'status']);
    runGh(['auth', 'status'], { timeoutMs: 1234 });
    runGhApi('GET', 'user');

    expect((spawnSyncSpy.mock.calls[0]?.[2] as { timeout?: number }).timeout).toBe(DEFAULT_FORGE_CLI_TIMEOUT_MS);
    expect((spawnSyncSpy.mock.calls[1]?.[2] as { timeout?: number }).timeout).toBe(1234);
    expect((spawnSyncSpy.mock.calls[2]?.[2] as { timeout?: number }).timeout).toBe(DEFAULT_FORGE_CLI_TIMEOUT_MS);
    expect(DEFAULT_FORGE_CLI_TIMEOUT_MS).toBeGreaterThan(0);
    expect(resolveForgeTimeoutMs()).toBe(DEFAULT_FORGE_CLI_TIMEOUT_MS);
    expect(resolveForgeTimeoutMs(0)).toBe(0);
  });

  test('runGhApiRestJson names the default timeout when a spawn times out without an explicit one', () => {
    const etimedout = Object.assign(new Error('spawnSync gh ETIMEDOUT'), { code: 'ETIMEDOUT' });
    spawnSyncSpy = spyOn(childProcess, 'spawnSync').mockReturnValue({
      status: null,
      stdout: null,
      stderr: null,
      error: etimedout,
      pid: 0,
      output: [],
      signal: 'SIGTERM',
    } as unknown as ReturnType<typeof childProcess.spawnSync>);

    expect(() => runGhApiRestJson('GET', 'repos/o/r')).toThrow(`gh api GET repos/o/r timed out after ${DEFAULT_FORGE_CLI_TIMEOUT_MS}ms`);
  });

  test('runGh raises the spawn buffer far above the 1 MiB default', () => {
    spawnSyncSpy = spyOn(childProcess, 'spawnSync').mockReturnValue(mockSpawnResult('ok', 0));

    runGh(['api', 'repos/o/r/pulls?per_page=100']);

    const options = spawnSyncSpy.mock.calls[0]?.[2] as { maxBuffer?: number };
    expect(options.maxBuffer).toBe(FORGE_CLI_MAX_BUFFER);
    expect(FORGE_CLI_MAX_BUFFER).toBeGreaterThanOrEqual(256 * 1024 * 1024);
  });


});

function mockAsyncChild(reply: {
  status?: number | null;
  stdout?: string;
  stderr?: string;
  error?: NodeJS.ErrnoException;
  delayMs?: number;
  neverClose?: boolean;
  onStdin?: (data: string) => void;
  onKill?: (signal?: NodeJS.Signals | number) => void;
}): childProcess.ChildProcess {
  const child = new EventEmitter() as childProcess.ChildProcess & {
    stdout: EventEmitter;
    stderr: EventEmitter;
    stdin: EventEmitter & { write: (chunk: string | Buffer) => boolean; end: (chunk?: string | Buffer) => void };
    killed: boolean;
    kill: (signal?: NodeJS.Signals | number) => boolean;
  };
  child.stdout = new EventEmitter() as never;
  child.stderr = new EventEmitter() as never;
  let stdinBuf = '';
  child.stdin = Object.assign(new EventEmitter(), {
    write: (chunk: string | Buffer) => {
      stdinBuf += String(chunk);
      return true;
    },
    end: (chunk?: string | Buffer) => {
      if (chunk !== undefined) stdinBuf += String(chunk);
      reply.onStdin?.(stdinBuf);
    },
  }) as never;
  child.killed = false;
  child.kill = (signal?: NodeJS.Signals | number) => {
    child.killed = true;
    reply.onKill?.(signal);
    return true;
  };
  if (!reply.neverClose) {
    const emitResult = () => {
      if (child.killed) return;
      if (reply.error) {
        child.emit('error', reply.error);
        return;
      }
      if (reply.stdout) child.stdout.emit('data', Buffer.from(reply.stdout, 'utf-8'));
      if (reply.stderr) child.stderr.emit('data', Buffer.from(reply.stderr, 'utf-8'));
      child.emit('close', reply.status ?? 0, null);
    };
    if (reply.delayMs !== undefined && reply.delayMs > 0) {
      setTimeout(emitResult, reply.delayMs);
    } else {
      queueMicrotask(emitResult);
    }
  }
  return child;
}

describe('cli async (gh)', () => {
  let spawnSpy: ReturnType<typeof spyOn<typeof childProcess, 'spawn'>>;

  afterEach(() => {
    spawnSpy?.mockRestore();
    setGhConcurrencyLimit(DEFAULT_GH_CONCURRENCY);
  });

  test('runGhAsync appends --repo when absent and does not duplicate when already present', async () => {
    spawnSpy = spyOn(childProcess, 'spawn').mockImplementation(() => mockAsyncChild({ stdout: 'ok', status: 0 }));

    await runGhAsync(['pr', 'view', '5'], { repo: 'owner/repo' });
    await runGhAsync(['pr', 'view', '5', '--repo', 'other/repo'], { repo: 'owner/repo' });

    expect(spawnSpy.mock.calls[0]?.[0]).toBe('gh');
    expect(spawnSpy.mock.calls[0]?.[1]).toEqual(['pr', 'view', '5', '--repo', 'owner/repo']);
    expect(spawnSpy.mock.calls[1]?.[1]).toEqual(['pr', 'view', '5', '--repo', 'other/repo']);
  });

  test('runGhAsync merges options.env over process.env without leaking into argv, and pipes options.input to stdin', async () => {
    let receivedStdin = '';
    spawnSpy = spyOn(childProcess, 'spawn').mockImplementation(() =>
      mockAsyncChild({
        stdout: '{"ok":true}',
        status: 0,
        onStdin: (data) => {
          receivedStdin = data;
        },
      }),
    );

    const res = await runGhApiAsync(
      'POST',
      'repos/o/r/issues/1/labels',
      { labels: ['x'] },
      { env: { GH_TOKEN: 'secret-token' } },
    );

    expect(res.status).toBe(0);
    const [, args, opts] = spawnSpy.mock.calls[0] as unknown as [string, string[], { env: Record<string, string> }];
    expect(opts.env.GH_TOKEN).toBe('secret-token');
    expect(opts.env.PATH).toBe(process.env.PATH);
    expect(args.some((a) => a.includes('secret-token'))).toBe(false);
    expect(receivedStdin).toBe('{"labels":["x"]}');
  });

  test('runGhAsync surfaces ENOENT untouched on the result', async () => {
    const enoent = Object.assign(new Error('spawn gh ENOENT'), { code: 'ENOENT' });
    spawnSpy = spyOn(childProcess, 'spawn').mockImplementation(() => mockAsyncChild({ error: enoent }));

    const result = await runGhAsync(['auth', 'status']);

    expect(result.status).toBeNull();
    expect(result.error).toBe(enoent);
    expect(result.error?.code).toBe('ENOENT');
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe('');
  });

  test('runGhAsync enforces options.timeoutMs by killing the child and returning ETIMEDOUT', async () => {
    let killed = false;
    spawnSpy = spyOn(childProcess, 'spawn').mockImplementation(() =>
      mockAsyncChild({
        neverClose: true,
        onKill: () => {
          killed = true;
        },
      }),
    );

    const result = await runGhAsync(['api', 'repos/o/r/pulls'], { timeoutMs: 25 });

    expect(killed).toBe(true);
    expect(result.status).toBeNull();
    expect(result.error?.code).toBe('ETIMEDOUT');

    await expect(runGhApiRestJsonAsync('GET', 'repos/o/r/pulls', undefined, { timeoutMs: 25 })).rejects.toThrow(
      'gh api GET repos/o/r/pulls timed out after 25ms',
    );
  });

  test('runGhAsync applies the default timeout when the caller omits timeoutMs', async () => {
    const timeoutSpy = spyOn(globalThis, 'setTimeout');
    try {
      spawnSpy = spyOn(childProcess, 'spawn').mockImplementation(() => mockAsyncChild({ stdout: 'ok', status: 0 }));
      await runGhAsync(['auth', 'status']);
      expect(timeoutSpy.mock.calls.some((c) => c[1] === DEFAULT_FORGE_CLI_TIMEOUT_MS)).toBe(true);
    } finally {
      timeoutSpy.mockRestore();
    }
  });

  test('runGhAsync with timeoutMs 0 opts out of the timeout', async () => {
    const timeoutSpy = spyOn(globalThis, 'setTimeout');
    try {
      spawnSpy = spyOn(childProcess, 'spawn').mockImplementation(() => mockAsyncChild({ stdout: 'ok', status: 0 }));
      await runGhAsync(['auth', 'status'], { timeoutMs: 0 });
      expect(timeoutSpy.mock.calls.some((c) => c[1] === DEFAULT_FORGE_CLI_TIMEOUT_MS)).toBe(false);
    } finally {
      timeoutSpy.mockRestore();
    }
  });

  test('runGh{Json,Text,ApiJson,ApiText}Async forward timeoutMs to the spawn timer', async () => {
    const timeoutSpy = spyOn(globalThis, 'setTimeout');
    try {
      spawnSpy = spyOn(childProcess, 'spawn').mockImplementation(() => mockAsyncChild({ stdout: '{"a":1}', status: 0 }));
      await runGhJsonAsync(['pr', 'view', '1'], { timeoutMs: 1111 });
      await runGhTextAsync(['pr', 'view', '1'], { timeoutMs: 2222 });
      await runGhApiJsonAsync('repos/o/r', { timeoutMs: 3333 });
      await runGhApiTextAsync('repos/o/r', { timeoutMs: 4444 });
      const delays = timeoutSpy.mock.calls.map((c) => c[1]);
      for (const ms of [1111, 2222, 3333, 4444]) expect(delays).toContain(ms);
    } finally {
      timeoutSpy.mockRestore();
    }
  });

  test('runGhAsync escalates to SIGKILL, with an unref\'d timer, when the child ignores SIGTERM', async () => {
    const signals: Array<NodeJS.Signals | number | undefined> = [];
    const timeoutSpy = spyOn(globalThis, 'setTimeout');
    try {
      spawnSpy = spyOn(childProcess, 'spawn').mockImplementation(() =>
        mockAsyncChild({ neverClose: true, onKill: (signal) => void signals.push(signal) }),
      );

      const result = await runGhAsync(['api', 'repos/o/r/pulls'], { timeoutMs: 5, killGraceMs: 15 });
      expect(result.error?.code).toBe('ETIMEDOUT');
      expect(signals).toEqual(['SIGTERM']);
      // Read while the timer is pending: a timer that has fired holds no ref either way.
      const escalation = timeoutSpy.mock.results.find((_, i) => timeoutSpy.mock.calls[i]?.[1] === 15)?.value as { hasRef?: () => boolean };
      expect(escalation?.hasRef?.()).toBe(false);

      await new Promise((r) => setTimeout(r, 60));
      expect(signals).toEqual(['SIGTERM', 'SIGKILL']);
    } finally {
      timeoutSpy.mockRestore();
    }
  });

  test.each(['close', 'error'])('runGhAsync does not SIGKILL a child whose %s follows SIGTERM', async (end) => {
    const signals: Array<NodeJS.Signals | number | undefined> = [];
    let child: childProcess.ChildProcess | undefined;
    spawnSpy = spyOn(childProcess, 'spawn').mockImplementation(() => {
      child = mockAsyncChild({ neverClose: true, onKill: (signal) => void signals.push(signal) });
      return child;
    });

    await runGhAsync(['api', 'repos/o/r/pulls'], { timeoutMs: 5, killGraceMs: 20 });
    child?.emit(end, end === 'error' ? new Error('gone') : null, 'SIGTERM');
    await new Promise((r) => setTimeout(r, 60));

    expect(signals).toEqual(['SIGTERM']);
  });

  test('runGhAsync enforces maxBuffer (FORGE_CLI_MAX_BUFFER ceiling) with ENOBUFS before returning partial output', async () => {
    let killed = false;
    spawnSpy = spyOn(childProcess, 'spawn').mockImplementation(() =>
      mockAsyncChild({
        stdout: '[{"body":"' + 'x'.repeat(256) + '"}]',
        status: 0,
        onKill: () => {
          killed = true;
        },
      }),
    );

    let message = '';
    try {
      await runGhAsync(['api', 'repos/o/r/pulls?per_page=100'], { maxBuffer: 64 });
    } catch (err) {
      message = (err as Error).message;
    }

    expect(killed).toBe(true);
    expect(message).toContain('ENOBUFS');
    expect(message).toContain('gh api repos/o/r/pulls?per_page=100');
    expect(message).toContain('64');
    expect(message).not.toMatch(/JSON/);
  });

  /** Spawns a child the test drives by hand, and records the signals it gets. */
  const drivenChild = () => {
    const signals: Array<NodeJS.Signals | number | undefined> = [];
    const child = mockAsyncChild({ neverClose: true, onKill: (signal) => void signals.push(signal) });
    return { child, signals, emit: (stream: 'stdout' | 'stderr', text: string) => child[stream]?.emit('data', Buffer.from(text, 'utf-8')) };
  };

  test.each(['stdout', 'stderr'] as const)('runGhAsync caps %s over all its chunks: the limit itself passes, one byte more kills the child', async (stream) => {
    for (const [chunks, fits] of [[['aaaa', 'bbbb'], true], [['aaaa', 'bbbb', 'c'], false]] as const) {
      const driven = drivenChild();
      spawnSpy = spyOn(childProcess, 'spawn').mockImplementation(() => driven.child);
      const run = runGhAsync(['api', 'x'], { maxBuffer: 8 });
      await Promise.resolve();
      for (const chunk of chunks) driven.emit(stream, chunk);
      driven.child.emit('close', 0, null);
      if (fits) {
        expect((await run)[stream]).toBe('aaaabbbb');
        expect(driven.signals).toEqual([]);
      } else {
        await expect(run).rejects.toThrow('gh api x: output exceeded the 8-byte spawn buffer (ENOBUFS) and was cut off');
        expect(driven.signals).toEqual(['SIGTERM']);
      }
    }
  });

  test('runGhAsync sends no signal to a child that ended in time, nor to any child when timeoutMs is 0', async () => {
    for (const [timeoutMs, closeAfterMs] of [[15, 0], [0, 30]]) {
      const driven = drivenChild();
      spawnSpy = spyOn(childProcess, 'spawn').mockImplementation(() => driven.child);
      const run = runGhAsync(['api', 'x'], { timeoutMs });
      await new Promise((r) => setTimeout(r, closeAfterMs));
      driven.child.emit('close', 0, null);
      expect((await run).status).toBe(0);
      await new Promise((r) => setTimeout(r, 30));
      expect(driven.signals).toEqual([]);
    }
  });

  test('runGhAsync counts stdout and stderr apart', async () => {
    const driven = drivenChild();
    spawnSpy = spyOn(childProcess, 'spawn').mockImplementation(() => driven.child);
    const run = runGhAsync(['api', 'x'], { maxBuffer: 8 });
    await Promise.resolve();
    driven.emit('stdout', '12345678');
    driven.emit('stderr', '87654321');
    driven.child.emit('close', 3, null);
    expect(await run).toEqual({ status: 3, stdout: '12345678', stderr: '87654321', error: null });
  });

  test('runGhAsync returns the output read before a timeout, and ignores what the dying child still sends', async () => {
    const driven = drivenChild();
    spawnSpy = spyOn(childProcess, 'spawn').mockImplementation(() => driven.child);
    const run = runGhAsync(['api', 'x'], { timeoutMs: 10, killGraceMs: 10, maxBuffer: 8 });
    await Promise.resolve();
    driven.emit('stdout', 'part');
    driven.emit('stderr', 'warn');
    const result = await run;
    expect(result).toMatchObject({ status: null, stdout: 'part', stderr: 'warn', error: { code: 'ETIMEDOUT' } });
    driven.emit('stdout', 'far more than eight bytes');
    driven.child.emit('close', null, 'SIGTERM');
    expect(driven.signals).toEqual(['SIGTERM']);
  });

  test('a run that overflows, times out or cannot spawn gives its slot back exactly once', async () => {
    setGhConcurrencyLimit(1);
    const [overflow, timeout, held, last] = [drivenChild(), drivenChild(), drivenChild(), drivenChild()];
    const spawns = [() => overflow.child, () => timeout.child, () => { throw new Error('spawn EAGAIN'); }, () => held.child, () => last.child];
    spawnSpy = spyOn(childProcess, 'spawn').mockImplementation(() => (spawns.shift() as () => childProcess.ChildProcess)());
    // Every later run waits from the start, so a slot given back twice would start one too early.
    const runs = [{ maxBuffer: 2 }, { timeoutMs: 20, killGraceMs: 10 }, {}, {}, {}].map((o, i) => runGhAsync(['api', String(i)], o));
    const messageOf = (run: Promise<unknown>) => run.then(() => 'resolved', (e: Error) => e.message);
    const [overflowed, unspawned] = [messageOf(runs[0]), messageOf(runs[2])];
    await Promise.resolve();
    expect(spawnSpy).toHaveBeenCalledTimes(1);

    overflow.emit('stdout', 'abc');
    overflow.emit('stderr', 'abc');
    overflow.child.emit('close', null, 'SIGTERM');
    expect(await overflowed).toContain('ENOBUFS');
    await new Promise((r) => setTimeout(r, 1));
    expect(overflow.signals).toEqual(['SIGTERM']);
    expect(spawnSpy).toHaveBeenCalledTimes(2);

    expect((await runs[1]).error?.code).toBe('ETIMEDOUT');
    timeout.child.emit('close', null, 'SIGTERM');
    expect(await unspawned).toBe('spawn EAGAIN');
    await new Promise((r) => setTimeout(r, 1));
    expect(spawnSpy).toHaveBeenCalledTimes(4);

    held.child.emit('close', 0, null);
    await runs[3];
    await new Promise((r) => setTimeout(r, 1));
    expect(spawnSpy).toHaveBeenCalledTimes(5);
    last.child.emit('close', 0, null);
    expect((await runs[4]).status).toBe(0);
  });

  test('a child that exits without reading its input reports its status, not the broken pipe', async () => {
    const driven = drivenChild();
    spawnSpy = spyOn(childProcess, 'spawn').mockImplementation(() => driven.child);
    const run = runGhAsync(['api', 'x', '--input', '-'], { input: 'unread' });
    await Promise.resolve();
    driven.child.stdin?.emit('error', new Error('EPIPE'));
    driven.child.emit('close', 1, null);
    expect((await run).status).toBe(1);
  });

  test('runGhApiJsonAsync parses JSON and runGhApiTextAsync preserves --allow-escape-sequences retry fallback', async () => {
    spawnSpy = spyOn(childProcess, 'spawn')
      .mockImplementationOnce(() => mockAsyncChild({ stdout: '{"workflow_runs":[]}', status: 0 }))
      .mockImplementationOnce(() =>
        mockAsyncChild({ stdout: '', stderr: 'unknown flag: --allow-escape-sequences', status: 1 }),
      )
      .mockImplementationOnce(() => mockAsyncChild({ stdout: 'old gh log', status: 0 }))
      .mockImplementationOnce(() => mockAsyncChild({ stdout: '', stderr: 'HTTP 403', status: 1 }));

    const data = await runGhApiJsonAsync<{ workflow_runs: unknown[] }>('repos/o/r/actions/runs?head_sha=abc', {
      repo: 'o/r',
    });
    expect(data).toEqual({ workflow_runs: [] });

    const log = await runGhApiTextAsync('repos/o/r/actions/jobs/9/logs');
    expect(log).toBe('old gh log');
    expect(spawnSpy.mock.calls[1]?.[1]).toEqual(['api', '--allow-escape-sequences', 'repos/o/r/actions/jobs/9/logs']);
    expect(spawnSpy.mock.calls[2]?.[1]).toEqual(['api', 'repos/o/r/actions/jobs/9/logs']);

    await expect(runGhApiTextAsync('repos/o/r/actions/jobs/9/logs')).rejects.toThrow('HTTP 403');
  });

  test('runGhJsonAsync and runGhTextAsync return the parsed or raw stdout and fall back from stderr to stdout to a generic message', async () => {
    spawnSpy = spyOn(childProcess, 'spawn')
      .mockImplementationOnce(() => mockAsyncChild({ stdout: '{"number":5}', status: 0 }))
      .mockImplementationOnce(() => mockAsyncChild({ stdout: 'comment posted', status: 0 }))
      .mockImplementationOnce(() => mockAsyncChild({ stderr: 'connection refused', status: 1 }))
      .mockImplementationOnce(() => mockAsyncChild({ stdout: 'partial output', status: 1 }))
      .mockImplementationOnce(() => mockAsyncChild({ status: 1 }));

    expect(await runGhJsonAsync<{ number: number }>(['pr', 'view', '5'], { repo: 'o/r' })).toEqual({ number: 5 });
    expect(spawnSpy.mock.calls[0]?.[1]).toEqual(['pr', 'view', '5', '--repo', 'o/r']);
    expect(await runGhTextAsync(['pr', 'comment', '5'])).toBe('comment posted');
    await expect(runGhJsonAsync(['pr', 'view', '5'])).rejects.toThrow('connection refused');
    await expect(runGhTextAsync(['pr', 'view', '5'])).rejects.toThrow('partial output');
    await expect(runGhJsonAsync(['pr', 'view', '5'])).rejects.toThrow('gh pr view 5 failed');
  });

  test('runGhApiRestJsonAsync names a timeout and reports a non-zero exit like the blocking twin', async () => {
    spawnSpy = spyOn(childProcess, 'spawn')
      .mockImplementationOnce(() => mockAsyncChild({ neverClose: true }))
      .mockImplementationOnce(() => mockAsyncChild({ stderr: 'HTTP 500', status: 1 }));

    await expect(runGhApiRestJsonAsync('GET', 'repos/o/r', undefined, { timeoutMs: 5 })).rejects.toThrow('timed out after 5ms');
    await expect(runGhApiRestJsonAsync('GET', 'repos/o/r')).rejects.toThrow('HTTP 500');
  });

  test('concurrency benchmark: 6 parallel 100ms runGhAsync calls complete in < 250ms (overlapping on the event loop)', async () => {
    spawnSpy = spyOn(childProcess, 'spawn').mockImplementation((_cmd, args) =>
      mockAsyncChild({ stdout: JSON.stringify({ arg: (args as string[])[1] }), status: 0, delayMs: 100 }),
    );

    const start = performance.now();
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) => runGhAsync(['api', `repos/o/r/item/${i}`])),
    );
    const elapsed = performance.now() - start;

    expect(results.map((r) => JSON.parse(r.stdout).arg)).toEqual([
      'repos/o/r/item/0',
      'repos/o/r/item/1',
      'repos/o/r/item/2',
      'repos/o/r/item/3',
      'repos/o/r/item/4',
      'repos/o/r/item/5',
    ]);
    expect(elapsed).toBeLessThan(250);
  });

  test('concurrency limiter caps active child processes at the configured limit (default 6) across a 12-query burst', async () => {
    expect(getGhConcurrencyLimit()).toBe(6);
    let active = 0;
    let peak = 0;

    spawnSpy = spyOn(childProcess, 'spawn').mockImplementation((_cmd, args) => {
      active++;
      peak = Math.max(peak, active);
      const child = mockAsyncChild({ stdout: (args as string[])[1], status: 0, delayMs: 40 });
      child.on('close', () => {
        active--;
      });
      return child;
    });

    const results = await Promise.all(
      Array.from({ length: 12 }, (_, i) => runGhAsync(['api', `ep-${i}`])),
    );

    expect(peak).toBe(6);
    expect(active).toBe(0);
    expect(results.map((r) => r.stdout)).toEqual(Array.from({ length: 12 }, (_, i) => `ep-${i}`));
  });

  test('concurrency limiter releases slots on errors and supports custom limits', async () => {
    setGhConcurrencyLimit(2);
    let active = 0;
    let peak = 0;

    spawnSpy = spyOn(childProcess, 'spawn').mockImplementation((_cmd, args) => {
      active++;
      peak = Math.max(peak, active);
      const idx = Number((args as string[])[1]);
      const child = mockAsyncChild(
        idx % 2 === 0
          ? { error: Object.assign(new Error('ENOENT'), { code: 'ENOENT' }), delayMs: 20 }
          : { stdout: `ok-${idx}`, status: 0, delayMs: 20 },
      );
      child.on('close', () => {
        active--;
      });
      child.on('error', () => {
        active--;
      });
      return child;
    });

    const results = await Promise.all(Array.from({ length: 6 }, (_, i) => runGhAsync(['api', String(i)])));

    expect(peak).toBe(2);
    expect(active).toBe(0);
    expect(results.filter((r) => r.error?.code === 'ENOENT')).toHaveLength(3);
    expect(results.filter((r) => r.status === 0)).toHaveLength(3);
  });
});
