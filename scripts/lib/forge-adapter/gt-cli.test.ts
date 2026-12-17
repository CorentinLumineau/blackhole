import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import * as childProcess from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { probeGt, resetGtIdentityCache, runGt, runGtApi, runGtApiJson, runGtText } from './gt-cli.ts';
import { DEFAULT_FORGE_CLI_TIMEOUT_MS, FORGE_CLI_MAX_BUFFER } from './spawn.ts';

const fixture = (name: string): string => fs.readFileSync(path.join(import.meta.dir, '../../../fixtures/gt', name), 'utf-8');

type Spawned = ReturnType<typeof childProcess.spawnSync>;

const spawned = (stdout: string, status: number, stderr = ''): Spawned =>
  ({ status, stdout, stderr, pid: 1, output: [], signal: null }) as unknown as Spawned;

const GITEA_VERSION = fixture('version-gitea.txt');
const GRAPHITE_VERSION = fixture('version-graphite.synthetic.txt');

/** Routes each spawn by its argv: `--version` answers the identity gate, anything else `reply`. */
const routeSpawn = (reply: (args: string[], input?: string) => Spawned, version = GITEA_VERSION) =>
  spyOn(childProcess, 'spawnSync').mockImplementation(((_tool: string, args: string[], options?: { input?: string }) =>
    args[0] === '--version' ? spawned(version, 0) : reply(args, options?.input)) as never);

describe('gt-cli', () => {
  let spy: ReturnType<typeof spyOn<typeof childProcess, 'spawnSync'>>;

  beforeEach(() => resetGtIdentityCache());
  afterEach(() => spy?.mockRestore());

  test('runGt spawns gt with the exact argv and options, after one identity check', () => {
    spy = routeSpawn(() => spawned('ok\n', 0));

    const result = runGt(['issue', 'list']);

    expect(spy.mock.calls[0]).toEqual(['gt', ['--version'], { encoding: 'utf-8', maxBuffer: FORGE_CLI_MAX_BUFFER, timeout: DEFAULT_FORGE_CLI_TIMEOUT_MS, env: process.env }]);
    expect(spy.mock.calls[1]).toEqual(['gt', ['issue', 'list'], { encoding: 'utf-8', maxBuffer: FORGE_CLI_MAX_BUFFER, timeout: DEFAULT_FORGE_CLI_TIMEOUT_MS, env: process.env }]);
    expect(result).toEqual({ status: 0, stdout: 'ok\n', stderr: '', error: null });
  });

  test('runGtApi passes the body on stdin with --input -, never -d, and returns stderr as headers', () => {
    spy = routeSpawn(() => spawned('{"id":3}', 0, 'HTTP/2.0 201 Created\r\n'));

    const result = runGtApi('POST', 'repos/acme/widgets/issues/4/comments', { a: 1 });

    const call = spy.mock.calls[1];
    expect(call[1]).toEqual(['api', '-i', '-X', 'POST', 'repos/acme/widgets/issues/4/comments', '--input', '-']);
    expect(call[2]).toEqual({ encoding: 'utf-8', maxBuffer: FORGE_CLI_MAX_BUFFER, timeout: DEFAULT_FORGE_CLI_TIMEOUT_MS, env: process.env, input: '{"a":1}' });
    expect(call[1]).not.toContain('-d');
    expect(result).toEqual({ body: '{"id":3}', headers: 'HTTP/2.0 201 Created\r\n' });
  });

  test('runGtApi without a body keeps the no-input option shape', () => {
    spy = routeSpawn(() => spawned('[]', 0, 'HTTP/2.0 200 OK\r\nX-Total-Count: 0\r\n'));

    runGtApi('GET', 'repos/acme/widgets/pulls');

    expect(spy.mock.calls[1][1]).toEqual(['api', '-i', '-X', 'GET', 'repos/acme/widgets/pulls']);
    expect(spy.mock.calls[1][2]).toEqual({ encoding: 'utf-8', maxBuffer: FORGE_CLI_MAX_BUFFER, timeout: DEFAULT_FORGE_CLI_TIMEOUT_MS, env: process.env });
  });

  test('the observed 404 stderr yields a thrown message the dependency probe reads as HTTP 404', () => {
    spy = routeSpawn(() => spawned('{"message":"not found"}', 1, fixture('api-404.stderr.txt')));

    let message = '';
    try {
      runGtApi('GET', 'repos/owner/repo/commits/abc/status');
    } catch (err) {
      message = (err as Error).message;
    }

    expect(message).toMatch(/\bHTTP\s*404\b/);
    expect(message).toContain('{"message":"not found"}');
  });

  test('runGtText returns stdout on success and throws stderr then stdout on failure', () => {
    spy = routeSpawn(() => spawned('posted', 0));
    expect(runGtText(['x'])).toBe('posted');

    spy.mockRestore();
    spy = routeSpawn(() => spawned('', 1, 'not found'));
    expect(() => runGtText(['x'])).toThrow('not found');

    spy.mockRestore();
    spy = routeSpawn(() => spawned('', 1));
    expect(() => runGtText(['x', 'y'])).toThrow('gt x y failed');
  });

  test('runGtApiJson parses the reply and maps an empty body to null', () => {
    spy = routeSpawn(() => spawned('{"id":3}', 0, 'HTTP/2.0 200 OK\r\n'));
    expect(runGtApiJson<{ id: number }>('GET', 'user').data).toEqual({ id: 3 });

    spy.mockRestore();
    spy = routeSpawn(() => spawned('', 0));
    expect(runGtApiJson('DELETE', 'repos/o/r/issues/1/labels/2').data).toBeNull();
  });

  test('a missing gt binary throws the install hint', () => {
    const enoent = Object.assign(new Error('spawnSync gt ENOENT'), { code: 'ENOENT' });
    spy = spyOn(childProcess, 'spawnSync').mockReturnValue({ status: null, stdout: null, stderr: null, error: enoent, pid: 0, output: [], signal: null } as unknown as Spawned);

    expect(() => runGt(['x'])).toThrow('Gitea CLI (gt) not found');
  });

  test('ENOBUFS is reported as a buffer overflow, not a JSON parse error over the cut output', () => {
    const truncated = '[{"url":"https://example.test/1","body":"cut mid-str';
    spy = routeSpawn(() => ({ ...spawned(truncated, 0), status: null, error: Object.assign(new Error('ENOBUFS'), { code: 'ENOBUFS' }) }) as unknown as Spawned);

    let message = '';
    try {
      runGtApiJson('GET', 'repos/o/r/issues');
    } catch (err) {
      message = (err as Error).message;
    }

    expect(message).toContain('ENOBUFS');
    expect(message).toContain(String(FORGE_CLI_MAX_BUFFER));
    expect(message).not.toContain('cut mid-str');
  });

  describe('identity gate', () => {
    test('a Graphite gt is refused before any request is spawned', () => {
      spy = routeSpawn(() => spawned('{}', 0), GRAPHITE_VERSION);

      expect(() => runGtApi('POST', 'repos/o/r/issues', { title: 'secret body' })).toThrow(/Graphite/);

      expect(spy.mock.calls.map((c) => (c[1] as string[])[0])).toEqual(['--version']);
    });

    test('a passing check is memoized: one --version spawn across two calls', () => {
      spy = routeSpawn(() => spawned('{}', 0));

      runGtApi('GET', 'user');
      runGtApi('GET', 'user');

      expect(spy.mock.calls.filter((c) => (c[1] as string[])[0] === '--version')).toHaveLength(1);
    });

    test('a failing check is not memoized: a later Gitea gt passes', () => {
      spy = routeSpawn(() => spawned('{}', 0), GRAPHITE_VERSION);
      expect(() => runGt(['x'])).toThrow(/Graphite/);
      expect(() => runGt(['x'])).toThrow(/Graphite/);
      expect(spy.mock.calls.filter((c) => (c[1] as string[])[0] === '--version')).toHaveLength(2);

      spy.mockRestore();
      spy = routeSpawn(() => spawned('ok', 0));
      expect(runGt(['x']).stdout).toBe('ok');
    });
  });

  describe('probeGt', () => {
    const probeWith = (authStdout: string, authStatus = 0, version = GITEA_VERSION) => {
      spy = spyOn(childProcess, 'spawnSync').mockImplementation(((_t: string, args: string[]) =>
        args[0] === '--version' ? spawned(version, 0) : spawned(authStdout, authStatus)) as never);
    };

    test('reports a missing binary with the install hint', () => {
      spy = spyOn(childProcess, 'spawnSync').mockReturnValue({ status: null, stdout: null, stderr: null, error: Object.assign(new Error('x'), { code: 'ENOENT' }), pid: 0, output: [], signal: null } as unknown as Spawned);
      const probe = probeGt();
      expect(probe.ok).toBe(false);
      expect(!probe.ok && probe.detail).toContain('gitea.com/gitea/cli');
      expect(!probe.ok && probe.detail).toContain('not found');
    });

    test('names the Graphite clash', () => {
      probeWith(fixture('auth-status.json'), 0, GRAPHITE_VERSION);
      const probe = probeGt();
      expect(!probe.ok && probe.detail).toContain('Graphite');
    });

    test.each([
      ['a non-zero exit', '', 4],
      ['unparseable output', 'not json', 0],
      ['an empty list', fixture('auth-status-empty.json'), 0],
      ['no credential', '[{"host":"https://h","active":true,"credential_available":false}]', 0],
    ])('logged out: %s', (_label, stdout, status) => {
      probeWith(stdout, status);
      const probe = probeGt();
      expect(!probe.ok && probe.detail).toContain('gt auth login --host URL');
    });

    test('logged in', () => {
      probeWith(fixture('auth-status.json'));
      expect(probeGt()).toEqual({ ok: true });
    });

    test('a bare repo host matches an https entry host, case and trailing slash ignored', () => {
      probeWith(fixture('auth-status.json'));
      expect(probeGt('forge.example.test')).toEqual({ ok: true });
      expect(probeGt('Forge.Example.Test/')).toEqual({ ok: true });
    });

    test('a host with no entry is reported with the login hint', () => {
      probeWith(fixture('auth-status.json'));
      const probe = probeGt('other.example.test');
      expect(!probe.ok && probe.detail).toContain('other.example.test');
      expect(!probe.ok && probe.detail).toContain('gt auth login --host URL');
    });
  });
});
