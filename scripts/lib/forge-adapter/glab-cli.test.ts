import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import * as childProcess from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from '../fs.ts';
import { IS_WINDOWS, writeBunCliStub } from '../test-fixtures.ts';
import { runGlab, runGlabJson, runGlabText } from './glab-cli.ts';
import { DEFAULT_FORGE_CLI_TIMEOUT_MS, FORGE_CLI_MAX_BUFFER } from './spawn.ts';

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

describe('glab-cli', () => {
  let spawnSyncSpy: ReturnType<typeof spyOn<typeof childProcess, 'spawnSync'>>;

  afterEach(() => {
    spawnSyncSpy?.mockRestore();
  });

  test('runGlab spawns glab with the exact argv', () => {
    spawnSyncSpy = spyOn(childProcess, 'spawnSync').mockReturnValue(mockSpawnResult('GitLab: gitlab.com\n', 0));

    const result = runGlab(['auth', 'status']);

    expect(spawnSyncSpy).toHaveBeenCalledWith('glab', ['auth', 'status'], { encoding: 'utf-8', maxBuffer: FORGE_CLI_MAX_BUFFER, timeout: DEFAULT_FORGE_CLI_TIMEOUT_MS, env: process.env });
    expect(result).toEqual({ status: 0, stdout: 'GitLab: gitlab.com\n', stderr: '', error: null });
  });

  test('runGlab applies the default timeout, honours an explicit one, and surfaces a timeout error', () => {
    const etimedout = Object.assign(new Error('spawnSync glab ETIMEDOUT'), { code: 'ETIMEDOUT' });
    spawnSyncSpy = spyOn(childProcess, 'spawnSync').mockReturnValue({
      status: null,
      stdout: null,
      stderr: null,
      error: etimedout,
      pid: 0,
      output: [],
      signal: 'SIGTERM',
    } as unknown as ReturnType<typeof childProcess.spawnSync>);

    const result = runGlab(['mr', 'list']);
    runGlab(['mr', 'list'], { timeoutMs: 777 });

    expect((spawnSyncSpy.mock.calls[0]?.[2] as { timeout?: number }).timeout).toBe(DEFAULT_FORGE_CLI_TIMEOUT_MS);
    expect((spawnSyncSpy.mock.calls[1]?.[2] as { timeout?: number }).timeout).toBe(777);
    expect(result.status).toBeNull();
    expect(result.error?.code).toBe('ETIMEDOUT');
  });

  test('runGlabText hands its input to the command', () => {
    spawnSyncSpy = spyOn(childProcess, 'spawnSync').mockReturnValue(mockSpawnResult('{}', 0));
    runGlabText(['api', 'x', '--input', '-'], { input: '{"a":1}' });
    expect(spawnSyncSpy).toHaveBeenCalledWith('glab', ['api', 'x', '--input', '-'], expect.objectContaining({ input: '{"a":1}' }));
  });

  test('runGlabJson appends --output json when --output is absent from the input args', () => {
    spawnSyncSpy = spyOn(childProcess, 'spawnSync').mockReturnValue(mockSpawnResult('[{"iid":4,"title":"mr"}]', 0));

    runGlabJson(['mr', 'list']);

    expect(spawnSyncSpy).toHaveBeenCalledWith('glab', ['mr', 'list', '--output', 'json'], {
      encoding: 'utf-8',
      maxBuffer: FORGE_CLI_MAX_BUFFER,
      timeout: DEFAULT_FORGE_CLI_TIMEOUT_MS,
      env: process.env,
    });
  });

  test('runGlabJson does not duplicate --output when already present', () => {
    spawnSyncSpy = spyOn(childProcess, 'spawnSync').mockReturnValue(mockSpawnResult('[]', 0));

    runGlabJson(['mr', 'list', '--output', 'json']);

    expect(spawnSyncSpy).toHaveBeenCalledWith('glab', ['mr', 'list', '--output', 'json'], {
      encoding: 'utf-8',
      maxBuffer: FORGE_CLI_MAX_BUFFER,
      timeout: DEFAULT_FORGE_CLI_TIMEOUT_MS,
      env: process.env,
    });
  });

  test('runGlabJson parses stdout JSON and returns it', () => {
    spawnSyncSpy = spyOn(childProcess, 'spawnSync').mockReturnValue(mockSpawnResult('[{"iid":4,"title":"mr"}]', 0));

    const rows = runGlabJson<Array<{ iid: number; title: string }>>(['mr', 'list']);

    expect(rows).toEqual([{ iid: 4, title: 'mr' }]);
  });

  test('runGlabJson throws with stderr on a non-zero exit', () => {
    spawnSyncSpy = spyOn(childProcess, 'spawnSync').mockReturnValue(mockSpawnResult('', 1, 'connection refused'));

    expect(() => runGlabJson(['mr', 'list'])).toThrow('connection refused');
  });

  test('runGlabJson falls back to stdout, then a generic message, when stderr is empty', () => {
    spawnSyncSpy = spyOn(childProcess, 'spawnSync').mockReturnValue(mockSpawnResult('partial output', 1));

    expect(() => runGlabJson(['mr', 'list'])).toThrow('partial output');

    spawnSyncSpy.mockReturnValue(mockSpawnResult('', 1));

    expect(() => runGlabJson(['mr', 'list'])).toThrow('glab mr list failed');
  });

  test('runGlabJson and runGlabText name the timeout and honour an explicit timeoutMs', () => {
    const etimedout = Object.assign(new Error('spawnSync glab ETIMEDOUT'), { code: 'ETIMEDOUT' });
    spawnSyncSpy = spyOn(childProcess, 'spawnSync').mockReturnValue({
      status: null,
      stdout: null,
      stderr: null,
      error: etimedout,
      pid: 0,
      output: [],
      signal: 'SIGTERM',
    } as unknown as ReturnType<typeof childProcess.spawnSync>);

    expect(() => runGlabJson(['mr', 'list'])).toThrow(`glab mr list timed out after ${DEFAULT_FORGE_CLI_TIMEOUT_MS}ms`);
    expect(() => runGlabJson(['mr', 'list'], { timeoutMs: 777 })).toThrow('glab mr list timed out after 777ms');
    expect((spawnSyncSpy.mock.calls[1]?.[2] as { timeout?: number }).timeout).toBe(777);
    expect(() => runGlabText(['mr', 'note', '4'], { timeoutMs: 555 })).toThrow('glab mr note 4 timed out after 555ms');
    expect((spawnSyncSpy.mock.calls[2]?.[2] as { timeout?: number }).timeout).toBe(555);
  });

  test('runGlabJson and runGlabText keep the spawn error message on ENOENT', () => {
    const enoent = Object.assign(new Error('spawnSync glab ENOENT'), { code: 'ENOENT' });
    spawnSyncSpy = spyOn(childProcess, 'spawnSync').mockReturnValue({
      status: null,
      stdout: null,
      stderr: null,
      error: enoent,
      pid: 0,
      output: [],
      signal: null,
    } as unknown as ReturnType<typeof childProcess.spawnSync>);

    expect(() => runGlabJson(['mr', 'list'])).toThrow('glab mr list failed: spawnSync glab ENOENT');
    expect(() => runGlabText(['mr', 'list'])).toThrow('glab mr list failed: spawnSync glab ENOENT');
  });

  test('runGlabJson names the command on malformed or empty JSON', () => {
    spawnSyncSpy = spyOn(childProcess, 'spawnSync').mockReturnValue(mockSpawnResult('<html>502</html>', 0));
    expect(() => runGlabJson(['mr', 'list'])).toThrow(/^glab mr list: malformed JSON response \(/);

    spawnSyncSpy.mockReturnValue(mockSpawnResult('', 0));
    expect(() => runGlabJson(['mr', 'list'])).toThrow('glab mr list: empty JSON response');
  });

  test('runGlabText returns raw stdout on success and throws the same way on failure', () => {
    spawnSyncSpy = spyOn(childProcess, 'spawnSync').mockReturnValue(mockSpawnResult('note posted', 0));
    expect(runGlabText(['mr', 'note', '4'])).toBe('note posted');

    spawnSyncSpy.mockReturnValue(mockSpawnResult('', 1, 'not found'));
    expect(() => runGlabText(['mr', 'note', '4'])).toThrow('not found');
  });

  test('runGlab surfaces an ENOENT error untouched on the raw result', () => {
    const enoent = Object.assign(new Error('spawnSync glab ENOENT'), { code: 'ENOENT' });
    spawnSyncSpy = spyOn(childProcess, 'spawnSync').mockReturnValue({
      status: null,
      stdout: null,
      stderr: null,
      error: enoent,
      pid: 0,
      output: [],
      signal: null,
    } as unknown as ReturnType<typeof childProcess.spawnSync>);

    const result = runGlab(['auth', 'status']);

    expect(result.status).toBeNull();
    expect(result.error).toBe(enoent);
    expect(result.error?.code).toBe('ENOENT');
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe('');
  });
  test('runGlab raises the spawn buffer far above the 1 MiB default', () => {
    spawnSyncSpy = spyOn(childProcess, 'spawnSync').mockReturnValue(mockSpawnResult('ok', 0));

    runGlab(['mr', 'list']);

    const options = spawnSyncSpy.mock.calls[0]?.[2] as { maxBuffer?: number };
    expect(options.maxBuffer).toBe(FORGE_CLI_MAX_BUFFER);
    expect(FORGE_CLI_MAX_BUFFER).toBeGreaterThanOrEqual(256 * 1024 * 1024);
  });

  test('runGlabJson reports ENOBUFS as a buffer overflow, not a JSON parse error over the cut output', () => {
    const truncated = '[{"url":"https://example.test/1","body":"cut mid-str';
    spawnSyncSpy = spyOn(childProcess, 'spawnSync').mockReturnValue({
      ...mockSpawnResult(truncated, 0),
      status: null,
      signal: 'SIGTERM',
      error: Object.assign(new Error('spawnSync glab ENOBUFS'), { code: 'ENOBUFS' }),
    } as unknown as ReturnType<typeof childProcess.spawnSync>);

    let message = '';
    try {
      runGlabJson(['mr', 'list']);
    } catch (err) {
      message = (err as Error).message;
    }

    expect(message).toContain('ENOBUFS');
    expect(message).toContain('glab mr');
    expect(message).toContain(String(FORGE_CLI_MAX_BUFFER));
    expect(message).not.toContain('cut mid-str');
    expect(message).not.toMatch(/JSON/);
  });

  test('runGlab honors a runtime process.env.PATH stub', () => {
    const dir = makeTempDir('blackhole-glab-stub');
    const originalPath = process.env.PATH;
    writeBunCliStub(dir, 'glab', 'console.log(JSON.stringify(process.argv.slice(2)));');
    process.env.PATH = IS_WINDOWS ? [dir, path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')].join(path.delimiter) : dir;
    try {
      const result = runGlab(['auth', 'status']);
      expect(result.status).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual(['auth', 'status']);
    } finally {
      if (originalPath === undefined) delete process.env.PATH;
      else process.env.PATH = originalPath;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
