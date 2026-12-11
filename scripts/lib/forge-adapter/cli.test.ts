import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import * as childProcess from 'child_process';
import { EventEmitter } from 'events';
import {
  DEFAULT_GH_CONCURRENCY,
  getGhConcurrencyLimit,
  runGh,
  runGhApi,
  runGhApiAsync,
  runGhApiJson,
  runGhApiJsonAsync,
  runGhApiRestJson,
  runGhApiRestJsonAsync,
  runGhApiText,
  runGhApiTextAsync,
  runGhAsync,
  runGhJson,
  runGhText,
  setGhConcurrencyLimit,
} from './cli.ts';
import { FORGE_CLI_MAX_BUFFER } from './spawn.ts';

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
      { encoding: 'utf-8', maxBuffer: FORGE_CLI_MAX_BUFFER },
    );
  });

  test('runGh does not duplicate --repo when the caller already supplied it', () => {
    spawnSyncSpy = spyOn(childProcess, 'spawnSync').mockReturnValue(mockSpawnResult('ok', 0));

    runGh(['pr', 'view', '5', '--repo', 'other/repo'], { repo: 'owner/repo' });

    expect(spawnSyncSpy).toHaveBeenCalledWith(
      'gh',
      ['pr', 'view', '5', '--repo', 'other/repo'],
      { encoding: 'utf-8', maxBuffer: FORGE_CLI_MAX_BUFFER },
    );
  });

  test('runGh omits --repo entirely when no options are given', () => {
    spawnSyncSpy = spyOn(childProcess, 'spawnSync').mockReturnValue(mockSpawnResult('ok', 0));

    runGh(['auth', 'status']);

    expect(spawnSyncSpy).toHaveBeenCalledWith('gh', ['auth', 'status'], { encoding: 'utf-8', maxBuffer: FORGE_CLI_MAX_BUFFER });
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

  test('runGhJson parses stdout JSON and returns it', () => {
    spawnSyncSpy = spyOn(childProcess, 'spawnSync').mockReturnValue(mockSpawnResult('{"number":5,"title":"pr"}', 0));

    const row = runGhJson<{ number: number; title: string }>(['pr', 'view', '5'], {
      repo: 'owner/repo',
    });

    expect(row).toEqual({ number: 5, title: 'pr' });
  });

  test('runGhJson throws with stderr on a non-zero exit', () => {
    spawnSyncSpy = spyOn(childProcess, 'spawnSync').mockReturnValue(mockSpawnResult('', 1, 'connection refused'));

    expect(() => runGhJson(['pr', 'view', '5'])).toThrow('connection refused');
  });

  test('runGhJson falls back to stdout, then a generic message, when stderr is empty', () => {
    spawnSyncSpy = spyOn(childProcess, 'spawnSync').mockReturnValue(mockSpawnResult('partial output', 1));

    expect(() => runGhJson(['pr', 'view', '5'])).toThrow('partial output');

    spawnSyncSpy.mockReturnValue(mockSpawnResult('', 1));

    expect(() => runGhJson(['pr', 'view', '5'])).toThrow('gh pr view 5 failed');
  });

  test('runGhText returns raw stdout on success and throws the same way on failure', () => {
    spawnSyncSpy = spyOn(childProcess, 'spawnSync').mockReturnValue(mockSpawnResult('comment posted', 0));
    expect(runGhText(['pr', 'comment', '5'])).toBe('comment posted');

    spawnSyncSpy.mockReturnValue(mockSpawnResult('', 1, 'not found'));
    expect(() => runGhText(['pr', 'comment', '5'])).toThrow('not found');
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

  test('runGhApiJson wraps the endpoint in a gh api call and pins repo passthrough', () => {
    spawnSyncSpy = spyOn(childProcess, 'spawnSync').mockReturnValue(mockSpawnResult('{"workflow_runs":[]}', 0));

    const data = runGhApiJson<{ workflow_runs: unknown[] }>(
      'repos/owner/repo/actions/runs?head_sha=abc',
      { repo: 'owner/repo' },
    );

    expect(spawnSyncSpy).toHaveBeenCalledWith(
      'gh',
      ['api', 'repos/owner/repo/actions/runs?head_sha=abc', '--repo', 'owner/repo'],
      { encoding: 'utf-8', maxBuffer: FORGE_CLI_MAX_BUFFER },
    );
    expect(data).toEqual({ workflow_runs: [] });
  });

  test('runGhApiText wraps the endpoint in a gh api call and returns raw text', () => {
    spawnSyncSpy = spyOn(childProcess, 'spawnSync').mockReturnValue(mockSpawnResult('raw log output', 0));

    const log = runGhApiText('repos/owner/repo/actions/jobs/9/logs', { repo: 'owner/repo' });

    expect(spawnSyncSpy).toHaveBeenCalledWith(
      'gh',
      ['api', '--allow-escape-sequences', 'repos/owner/repo/actions/jobs/9/logs', '--repo', 'owner/repo'],
      { encoding: 'utf-8', maxBuffer: FORGE_CLI_MAX_BUFFER },
    );
    expect(log).toBe('raw log output');
  });

  test('runGhApiText retries without the flag when an older gh rejects it as unknown', () => {
    spawnSyncSpy = spyOn(childProcess, 'spawnSync')
      .mockReturnValueOnce({ ...mockSpawnResult('', 1), stderr: 'unknown flag: --allow-escape-sequences' } as unknown as ReturnType<typeof childProcess.spawnSync>)
      .mockReturnValueOnce(mockSpawnResult('old gh log', 0));

    const log = runGhApiText('repos/owner/repo/actions/jobs/9/logs');

    expect(spawnSyncSpy.mock.calls[1]?.[1]).toEqual(['api', 'repos/owner/repo/actions/jobs/9/logs']);
    expect(log).toBe('old gh log');
  });

  test('runGhApiText throws on any other failure without retrying', () => {
    spawnSyncSpy = spyOn(childProcess, 'spawnSync').mockReturnValue({ ...mockSpawnResult('', 1), stderr: 'HTTP 403' } as unknown as ReturnType<typeof childProcess.spawnSync>);

    expect(() => runGhApiText('repos/owner/repo/actions/jobs/9/logs')).toThrow('HTTP 403');
    expect(spawnSyncSpy).toHaveBeenCalledTimes(1);
  });
  test('runGh raises the spawn buffer far above the 1 MiB default', () => {
    spawnSyncSpy = spyOn(childProcess, 'spawnSync').mockReturnValue(mockSpawnResult('ok', 0));

    runGh(['api', 'repos/o/r/pulls?per_page=100']);

    const options = spawnSyncSpy.mock.calls[0]?.[2] as { maxBuffer?: number };
    expect(options.maxBuffer).toBe(FORGE_CLI_MAX_BUFFER);
    expect(FORGE_CLI_MAX_BUFFER).toBeGreaterThanOrEqual(256 * 1024 * 1024);
  });

  test('runGhJson reports ENOBUFS as a buffer overflow, not a JSON parse error over the cut output', () => {
    const truncated = '[{"url":"https://example.test/1","body":"cut mid-str';
    spawnSyncSpy = spyOn(childProcess, 'spawnSync').mockReturnValue({
      ...mockSpawnResult(truncated, 0),
      status: null,
      signal: 'SIGTERM',
      error: Object.assign(new Error('spawnSync gh ENOBUFS'), { code: 'ENOBUFS' }),
    } as unknown as ReturnType<typeof childProcess.spawnSync>);

    let message = '';
    try {
      runGhJson(['api', 'repos/o/r/pulls?per_page=100']);
    } catch (err) {
      message = (err as Error).message;
    }

    expect(message).toContain('ENOBUFS');
    expect(message).toContain('gh api');
    expect(message).toContain(String(FORGE_CLI_MAX_BUFFER));
    expect(message).not.toContain('cut mid-str');
    expect(message).not.toMatch(/JSON/);
  });
  test('runGhApiRestJson sends a JSON body on stdin with the raised buffer and parses the reply', () => {
    spawnSyncSpy = spyOn(childProcess, 'spawnSync').mockReturnValue(mockSpawnResult('{"number":7}', 0));

    const data = runGhApiRestJson<{ number: number }>('PATCH', 'repos/o/r/pulls/7', { title: 't' });

    expect(spawnSyncSpy).toHaveBeenCalledWith(
      'gh',
      ['api', '-X', 'PATCH', 'repos/o/r/pulls/7', '--input', '-'],
      { encoding: 'utf-8', maxBuffer: FORGE_CLI_MAX_BUFFER, input: '{"title":"t"}' },
    );
    expect(data).toEqual({ number: 7 });
  });

  test('runGhApiRestJson throws the stderr text on a non-zero exit', () => {
    spawnSyncSpy = spyOn(childProcess, 'spawnSync').mockReturnValue(mockSpawnResult('', 1, 'HTTP 422: Validation Failed'));

    expect(() => runGhApiRestJson('GET', 'repos/o/r/pulls')).toThrow('HTTP 422: Validation Failed');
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
  onKill?: () => void;
}): childProcess.ChildProcess {
  const child = new EventEmitter() as childProcess.ChildProcess & {
    stdout: EventEmitter;
    stderr: EventEmitter;
    stdin: EventEmitter & { write: (chunk: string | Buffer) => boolean; end: (chunk?: string | Buffer) => void };
    killed: boolean;
    kill: () => boolean;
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
  child.kill = () => {
    child.killed = true;
    reply.onKill?.();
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
