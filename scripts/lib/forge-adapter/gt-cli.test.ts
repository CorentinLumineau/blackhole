import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import * as childProcess from 'child_process';
import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as path from 'path';
import {
  DEFAULT_GT_CONCURRENCY,
  getGtConcurrencyLimit,
  probeGt,
  resetGtIdentityCache,
  runGt,
  runGtApi,
  runGtApiAsync,
  runGtApiJson,
  runGtApiJsonAsync,
  runGtAsync,
  setGtConcurrencyLimit,
} from './gt-cli.ts';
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

  test('runGtApi names the call when a failed one printed nothing', () => {
    spy = routeSpawn(() => spawned('', 1));
    expect(() => runGtApi('GET', 'user')).toThrow('gt api -i -X GET user failed');
  });

  test('runGtApiJson passes timeoutMs through and names the timeout on ETIMEDOUT', () => {
    const etimedout = Object.assign(new Error('spawnSync gt ETIMEDOUT'), { code: 'ETIMEDOUT' });
    spy = routeSpawn(() => ({ ...spawned('', 0), status: null, error: etimedout }) as unknown as Spawned);

    expect(() => runGtApiJson('GET', 'user')).toThrow(`gt api -i -X GET user timed out after ${DEFAULT_FORGE_CLI_TIMEOUT_MS}ms`);
    expect(() => runGtApiJson('GET', 'user', undefined, undefined, { timeoutMs: 777 })).toThrow('gt api -i -X GET user timed out after 777ms');
    expect((spy.mock.calls.at(-1)?.[2] as { timeout?: number }).timeout).toBe(777);
  });

  test('runGtApi keeps the spawn error message on ENOENT-style failures with no output', () => {
    const enoent = Object.assign(new Error('spawnSync gt ENOENT'), { code: 'ENOENT' });
    spy = routeSpawn(() => ({ ...spawned('', 0), status: null, error: enoent }) as unknown as Spawned);
    expect(() => runGtApi('GET', 'user')).toThrow('gt api -i -X GET user failed: spawnSync gt ENOENT');
  });

  test('runGtApiJson names the endpoint on malformed JSON', () => {
    spy = routeSpawn(() => spawned('<html>', 0));
    expect(() => runGtApiJson('GET', 'repos/o/r/issues')).toThrow(/^gt api GET repos\/o\/r\/issues: malformed JSON response \(/);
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

    const noOutput = (extra: object): Spawned => ({ ...spawned('', 0), status: null, ...extra }) as unknown as Spawned;
    const unread: Array<[string, Spawned, string]> = [
      ['timed out', noOutput({ error: Object.assign(new Error('spawnSync gt ETIMEDOUT'), { code: 'ETIMEDOUT' }) }), `gt --version timed out after ${DEFAULT_FORGE_CLI_TIMEOUT_MS}ms`],
      ['could not be started', noOutput({ error: Object.assign(new Error('spawnSync gt EACCES'), { code: 'EACCES' }) }), 'gt --version failed: spawnSync gt EACCES'],
      ['was killed', noOutput({ signal: 'SIGKILL' }), 'gt --version failed'],
      ['ended with an error and no output', spawned('', 1), 'gt --version failed'],
    ];
    test.each(unread)('a --version that %s is named, not taken for a foreign gt', (_case, result, message) => {
      spy = spyOn(childProcess, 'spawnSync').mockReturnValue(result);

      expect(() => runGt(['x'])).toThrow(new Error(message));
      expect(probeGt()).toEqual({ ok: false, detail: message });
    });

    test('a gt that answers without the Gitea marker is foreign, also when it prints nothing or exits with an error', () => {
      for (const answer of [spawned('', 0), spawned('unknown flag: --version', 1)]) {
        spy = spyOn(childProcess, 'spawnSync').mockReturnValue(answer);
        expect(() => runGt(['x'])).toThrow(/Graphite/);
        spy.mockRestore();
      }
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

    test('a login list gt could not give is named, so "no login" is not taken for a missing one', () => {
      const error = spyOn(console, 'error').mockImplementation(() => {});
      try {
        probeWith(fixture('auth-status-empty.json'));
        probeGt();
        expect(error).not.toHaveBeenCalled();
        spy.mockRestore();
        probeWith('not json');
        probeGt();
        spy.mockRestore();
        spy = routeSpawn(() => spawned('', 1, 'unknown flag: --json'));
        probeGt();
        const [unparseable, failed] = error.mock.calls.map(([line]) => String(line));
        expect(unparseable).toMatch(/^gt logins not read: .*JSON/);
        expect(failed).toBe('gt logins not read: unknown flag: --json');
      } finally {
        error.mockRestore();
      }
    });

    test('logged in', () => {
      probeWith(fixture('auth-status.json'));
      expect(probeGt()).toEqual({ ok: true });
    });

    test('a bare repo host matches an https entry host, case ignored', () => {
      probeWith(fixture('auth-status.json'));
      expect(probeGt({ repo: 'forge.example.test/o/r' })).toEqual({ ok: true });
      expect(probeGt({ repo: 'Forge.Example.Test/o/r' })).toEqual({ ok: true });
    });

    test('a host with no entry is reported with the login hint', () => {
      probeWith(fixture('auth-status.json'));
      const probe = probeGt({ repo: 'other.example.test/o/r' });
      expect(!probe.ok && probe.detail).toContain('no gt login for other.example.test');
      expect(!probe.ok && probe.detail).toContain('gt auth login --host URL');
    });

    test('a login on another instance does not make this one ready', () => {
      probeWith(JSON.stringify([
        { host: 'https://a.test', active: true, credential_available: true },
        { host: 'https://b.test', active: true, credential_available: false },
      ]));
      expect(probeGt({ repo: 'a.test/o/r' })).toEqual({ ok: true });
      expect(probeGt({ repo: 'b.test/o/r' }).ok).toBe(false);
    });
  });

  describe('the instance a call goes to', () => {
    const HOST_VARS = ['GITEA_CLI_HOST', 'GITEA_INSTANCE_URL', 'GITEA_SERVER_URL', 'GITHUB_SERVER_URL', 'GITEA_ACTIONS', 'GITEA_TOKEN'];
    const saved = HOST_VARS.map((name) => [name, process.env[name]] as const);
    const restore = () => saved.forEach(([name, value]) => (value === undefined ? delete process.env[name] : (process.env[name] = value)));
    beforeEach(() => HOST_VARS.forEach((name) => delete process.env[name]));
    afterEach(restore);

    /** Calls the API for `repo` with these logins and this origin, and returns the GITEA_CLI_HOST each `gt api` got. */
    const hostsFor = (repo: string, { logins = ['https://a.test', 'https://b.test:3000'], origin = '' } = {}, calls = 1): Array<string | undefined> => {
      spy = spyOn(childProcess, 'spawnSync').mockImplementation(((tool: string, args: string[]) => {
        if (tool === 'git') return origin ? spawned(`${origin}\n`, 0) : spawned('', 2, 'no origin');
        if (args[0] === '--version') return spawned(GITEA_VERSION, 0);
        return spawned(args[0] === 'auth' ? JSON.stringify(logins.map((host) => ({ host }))) : '{}', 0);
      }) as never);
      for (let i = 0; i < calls; i++) runGtApi('POST', 'repos/o/r/issues', { title: 't' }, { repo, checkout: '/work' });
      return spy.mock.calls.filter((c) => (c[1] as string[])[0] === 'api').map((c) => (c[2] as { env: NodeJS.ProcessEnv }).env.GITEA_CLI_HOST);
    };

    test('is the host the repo names, spelled as its login', () => {
      expect(hostsFor('B.test:3000/o/r')).toEqual(['https://b.test:3000']);
    });

    test.each([
      ['https', 'https://a.test/o/r.git', 'https://a.test'],
      ['https with a user', 'https://me@a.test/o/r.git', 'https://a.test'],
      ['scp-like SSH', 'git@b.test:o/r.git', 'https://b.test:3000'],
      ['SSH with its own port', 'ssh://git@b.test:2222/o/r.git', 'https://b.test:3000'],
    ])('is the origin\'s when the repo names none: %s', (_label, origin, host) => {
      expect(hostsFor('o/r', { origin })).toEqual([host]);
    });

    test('keeps the sub-path an instance is served under', () => {
      expect(hostsFor('o/r', { origin: 'https://c.test/git/o/r.git', logins: ['https://c.test/git'] })).toEqual(['https://c.test/git']);
      spy.mockRestore();
      resetGtIdentityCache();
      expect(hostsFor('c.test/git/o/r', { logins: ['https://c.test/git'] })).toEqual(['https://c.test/git']);
    });

    test.each([
      ['a named host', 'c.test/o/r', ''],
      ['an https origin, even with one login elsewhere', 'o/r', 'https://c.test/o/r.git'],
      ['an https origin on another port', 'o/r', 'https://a.test:8443/o/r.git'],
      ['an SSH origin', 'o/r', 'git@c.test:o/r.git'],
    ])('is refused before the request when gt has no login for it: %s', (_label, repo, origin) => {
      expect(() => hostsFor(repo, { origin, logins: ['https://a.test'] })).toThrow(/no gt login for .*gt auth login --host URL/);
      expect(spy.mock.calls.some((c) => (c[1] as string[])[0] === 'api')).toBe(false);
    });

    test.each([
      [['https://a.test:1', 'https://a.test:2']],
      [['https://a.test', 'https://a.test:3000']],
    ])('is refused when an SSH origin fits two logins: %j', (logins) => {
      expect(() => hostsFor('o/r', { origin: 'git@a.test:o/r.git', logins })).toThrow('no gt login for a.test');
    });

    test('is the one the user set for gt when an SSH origin fits no login, or two', () => {
      process.env.GITEA_CLI_HOST = 'https://b.test:3000';
      expect(hostsFor('o/r', { origin: 'git@ssh.b.test:o/r.git' })).toEqual(['https://b.test:3000']);
      spy.mockRestore();
      resetGtIdentityCache();
      expect(hostsFor('o/r', { origin: 'git@b.test:o/r.git', logins: ['https://b.test', 'https://b.test:3000'] })).toEqual(['https://b.test:3000']);
    });

    test.each([
      ['a login the origin fits', 'git@a.test:o/r.git', 'https://a.test'],
      ['an https origin gt has no login for', 'https://c.test/o/r.git', null],
      ['an SSH origin that fits two other logins', 'git@c.test:o/r.git', null, 'https://b.test:3000', ['https://c.test', 'https://c.test:3000', 'https://b.test:3000']],
      ['an SSH origin, when gt has no login for it either', 'git@c.test:o/r.git', null, 'https://d.test'],
    ])('is not changed by what the user set for gt: %s', (_label, origin, host, chosen = 'https://b.test:3000', logins = undefined) => {
      process.env.GITEA_CLI_HOST = chosen as string;
      if (host) expect(hostsFor('o/r', { origin })).toEqual([host]);
      else expect(() => hostsFor('o/r', { origin, logins: logins as string[] | undefined })).toThrow('no gt login for c.test');
    });

    test.each([
      ['no origin', ''],
      ['a local origin', '/srv/git/r.git'],
      ['an origin on another forge', 'https://github.com/o/r.git'],
    ])('is left to gt when nothing names it: %s', (_label, origin) => {
      expect(hostsFor('o/r', { origin })).toEqual([undefined]);
    });

    test('is looked up once per process', () => {
      expect(hostsFor('a.test/o/r', {}, 3)).toEqual(Array(3).fill('https://a.test'));
      expect(spy.mock.calls.filter((c) => (c[1] as string[])[0] === 'auth')).toHaveLength(1);
    });

    test('takes the instance of the token from GITHUB_SERVER_URL in Gitea Actions only, as gt does', () => {
      process.env.GITEA_TOKEN = 'secret';
      process.env.GITHUB_SERVER_URL = 'https://a.test';
      expect(hostsFor('b.test:3000/o/r')).toEqual([undefined]);
      spy.mockRestore();
      resetGtIdentityCache();
      process.env.GITEA_ACTIONS = 'true';
      expect(() => hostsFor('b.test:3000/o/r')).toThrow('GITEA_TOKEN is for https://a.test, not for b.test:3000');
    });

    test('never sends GITEA_TOKEN to an instance it is not for', () => {
      process.env.GITEA_TOKEN = 'secret';
      process.env.GITEA_INSTANCE_URL = 'https://a.test';
      expect(hostsFor('a.test/o/r')).toEqual(['https://a.test']);
      spy.mockRestore();
      resetGtIdentityCache();
      expect(() => hostsFor('b.test:3000/o/r')).toThrow('GITEA_TOKEN is for https://a.test, not for b.test:3000');
      expect(spy.mock.calls.some((c) => (c[1] as string[])[0] === 'api')).toBe(false);
    });
  });

  describe('async gt spawns (runGtAsync / runGtApiAsync / runGtApiJsonAsync)', () => {
    let spawnSpy: ReturnType<typeof spyOn<typeof childProcess, 'spawn'>>;

    type MockAsyncChildOptions = {
      stdout?: string;
      stderr?: string;
      status?: number | null;
      error?: NodeJS.ErrnoException;
      delayMs?: number;
      neverClose?: boolean;
      onKill?: (signal?: NodeJS.Signals | number) => void;
      onStdin?: (data: string) => void;
    };

    const mockAsyncChild = (opts: MockAsyncChildOptions = {}): childProcess.ChildProcess => {
      const child = new EventEmitter() as childProcess.ChildProcess & {
        stdout: EventEmitter;
        stderr: EventEmitter;
        stdin: EventEmitter & { write: (d: string) => boolean; end: () => void };
        kill: (signal?: NodeJS.Signals | number) => boolean;
      };
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      let stdinBuf = '';
      child.stdin = Object.assign(new EventEmitter(), {
        write: (d: string) => {
          stdinBuf += d;
          return true;
        },
        end: () => {
          opts.onStdin?.(stdinBuf);
        },
      });
      child.kill = (signal?: NodeJS.Signals | number) => {
        opts.onKill?.(signal);
        return true;
      };
      const emit = (): void => {
        if (opts.error) {
          child.emit('error', opts.error);
          return;
        }
        if (opts.stdout) child.stdout.emit('data', Buffer.from(opts.stdout, 'utf-8'));
        if (opts.stderr) child.stderr.emit('data', Buffer.from(opts.stderr, 'utf-8'));
        if (!opts.neverClose) child.emit('close', opts.status ?? 0);
      };
      if (opts.delayMs !== undefined) setTimeout(emit, opts.delayMs);
      else queueMicrotask(emit);
      return child;
    };

    afterEach(() => {
      spawnSpy?.mockRestore();
      setGtConcurrencyLimit(DEFAULT_GT_CONCURRENCY);
    });

    test('concurrent runGtApiJsonAsync calls overlap up to the concurrency limit and only check identity and auth once', async () => {
      let inFlight = 0;
      let maxInFlight = 0;
      const seen: string[][] = [];
      setGtConcurrencyLimit(3);
      spawnSpy = spyOn(childProcess, 'spawn').mockImplementation(((_tool: string, args: string[]) => {
        seen.push(args);
        if (args[0] === '--version') return mockAsyncChild({ stdout: GITEA_VERSION, status: 0, delayMs: 5 });
        if (args[0] === 'auth') return mockAsyncChild({ stdout: JSON.stringify([{ host: 'https://a.test' }]), status: 0, delayMs: 5 });
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        const child = mockAsyncChild({ stdout: JSON.stringify({ endpoint: args[4] }), stderr: 'HTTP/1.1 200 OK\n', status: 0, delayMs: 25 });
        child.once('close', () => {
          inFlight--;
        });
        return child;
      }) as never);

      const results = await Promise.all(
        [1, 2, 3, 4, 5].map((n) => runGtApiJsonAsync<{ endpoint: string }>('GET', `repos/o/r/pulls/${n}`, undefined, { repo: 'a.test/o/r' })),
      );

      expect(results.map((r) => r.data.endpoint)).toEqual([
        'repos/o/r/pulls/1',
        'repos/o/r/pulls/2',
        'repos/o/r/pulls/3',
        'repos/o/r/pulls/4',
        'repos/o/r/pulls/5',
      ]);
      expect(maxInFlight).toBe(3);
      expect(seen.filter((a) => a[0] === '--version')).toHaveLength(1);
      expect(seen.filter((a) => a[0] === 'auth')).toHaveLength(1);
      expect(getGtConcurrencyLimit()).toBe(3);
    });

    test('runGtApiAsync passes body on stdin with --input -, sets GITEA_CLI_HOST, and returns stderr as headers', async () => {
      let stdinReceived = '';
      spawnSpy = spyOn(childProcess, 'spawn').mockImplementation(((_tool: string, args: string[]) => {
        if (args[0] === '--version') return mockAsyncChild({ stdout: GITEA_VERSION, status: 0 });
        if (args[0] === 'auth') return mockAsyncChild({ stdout: JSON.stringify([{ host: 'https://a.test' }]), status: 0 });
        return mockAsyncChild({
          stdout: '{"id":9}',
          stderr: 'HTTP/2.0 201 Created\r\n',
          status: 0,
          onStdin: (data) => {
            stdinReceived = data;
          },
        });
      }) as never);

      const res = await runGtApiAsync('POST', 'repos/o/r/issues/4/comments', { body: 'hi' }, { repo: 'a.test/o/r' });
      expect(res).toEqual({ body: '{"id":9}', headers: 'HTTP/2.0 201 Created\r\n' });
      expect(stdinReceived).toBe('{"body":"hi"}');
      const apiCall = spawnSpy.mock.calls.find((c) => (c[1] as string[])[0] === 'api');
      expect(apiCall?.[1]).toEqual(['api', '-i', '-X', 'POST', 'repos/o/r/issues/4/comments', '--input', '-']);
      expect((apiCall?.[2] as { env?: NodeJS.ProcessEnv }).env?.GITEA_CLI_HOST).toBe('https://a.test');
    });

    test('runGtApiJsonAsync refuses Graphite gt before sending any request body and reports timeouts', async () => {
      spawnSpy = spyOn(childProcess, 'spawn').mockImplementation((() => mockAsyncChild({ stdout: GRAPHITE_VERSION, status: 0 })) as never);
      await expect(runGtApiJsonAsync('POST', 'repos/o/r/issues', { title: 'secret' })).rejects.toThrow(/Graphite/);
      expect(spawnSpy.mock.calls).toHaveLength(1);

      spawnSpy.mockRestore();
      resetGtIdentityCache();
      spawnSpy = spyOn(childProcess, 'spawn').mockImplementation(((_tool: string, args: string[]) =>
        args[0] === '--version' ? mockAsyncChild({ stdout: GITEA_VERSION, status: 0 }) : mockAsyncChild({ neverClose: true }),
      ) as never);
      await expect(runGtApiJsonAsync('GET', 'user', undefined, undefined, { timeoutMs: 25 })).rejects.toThrow('gt api -i -X GET user timed out after 25ms');
    });

    test('an async --version that timed out is named, not taken for a foreign gt', async () => {
      const timedOut = Object.assign(new Error('spawn gt ETIMEDOUT'), { code: 'ETIMEDOUT' });
      spawnSpy = spyOn(childProcess, 'spawn').mockImplementation((() => mockAsyncChild({ error: timedOut })) as never);
      await expect(runGtAsync(['x'])).rejects.toThrow(new Error(`gt --version timed out after ${DEFAULT_FORGE_CLI_TIMEOUT_MS}ms`));
    });

    test('runGtAsync verifies identity and validates setGtConcurrencyLimit', async () => {
      expect(() => setGtConcurrencyLimit(0)).toThrow(RangeError);
      spawnSpy = spyOn(childProcess, 'spawn').mockImplementation(((_tool: string, args: string[]) =>
        mockAsyncChild({ stdout: args[0] === '--version' ? GITEA_VERSION : 'ok\n', status: 0 }),
      ) as never);
      const res = await runGtAsync(['issue', 'list']);
      expect(res).toEqual({ status: 0, stdout: 'ok\n', stderr: '', error: null });
    });

    test('failed async identity and host probes are not cached, so subsequent calls retry cleanly without resetting the cache', async () => {
      let versionAttempts = 0;
      let authAttempts = 0;
      spawnSpy = spyOn(childProcess, 'spawn').mockImplementation(((_tool: string, args: string[]) => {
        if (args[0] === '--version') {
          versionAttempts++;
          return versionAttempts === 1
            ? mockAsyncChild({ error: Object.assign(new Error('spawn gt ENOENT'), { code: 'ENOENT' }) })
            : mockAsyncChild({ stdout: GITEA_VERSION, status: 0 });
        }
        if (args[0] === 'auth') {
          authAttempts++;
          return authAttempts === 1
            ? mockAsyncChild({ stdout: '[]', status: 0 })
            : mockAsyncChild({ stdout: JSON.stringify([{ host: 'https://a.test' }]), status: 0 });
        }
        return mockAsyncChild({ stdout: '{"ok":true}', status: 0 });
      }) as never);

      // 1st call fails identity check (ENOENT); cache must not retain the failure.
      await expect(runGtApiJsonAsync('GET', 'user', undefined, { repo: 'a.test/o/r' })).rejects.toThrow('Gitea CLI (gt) not found');
      // 2nd call passes identity check, fails host lookup (empty logins); cache must not retain the failure.
      await expect(runGtApiJsonAsync('GET', 'user', undefined, { repo: 'a.test/o/r' })).rejects.toThrow('no gt login for a.test');
      // 3rd call reuses the verified identity, retries auth status, and succeeds.
      expect((await runGtApiJsonAsync<{ ok: boolean }>('GET', 'user', undefined, { repo: 'a.test/o/r' })).data).toEqual({ ok: true });
      expect(versionAttempts).toBe(2);
      expect(authAttempts).toBe(2);
    });

    test('async gt maxBuffer overflow (ENOBUFS) rejects descriptively and releases the concurrency slot', async () => {
      setGtConcurrencyLimit(1);
      let apiCalls = 0;
      spawnSpy = spyOn(childProcess, 'spawn').mockImplementation(((_tool: string, args: string[]) => {
        if (args[0] === '--version') return mockAsyncChild({ stdout: GITEA_VERSION, status: 0 });
        apiCalls++;
        return apiCalls === 1
          ? mockAsyncChild({ stdout: '{"overflow":"exceeds-8-bytes"}', status: 0 })
          : mockAsyncChild({ stdout: '{"ok":1}', status: 0 });
      }) as never);

      await expect(runGtApiJsonAsync('GET', 'repos/o/r/pulls', undefined, undefined, { maxBuffer: 8 })).rejects.toThrow(
        /gt api -i -X GET repos\/o\/r\/pulls: output exceeded the 8-byte spawn buffer \(ENOBUFS\)/,
      );
      expect((await runGtApiJsonAsync<{ ok: number }>('GET', 'repos/o/r/pulls')).data).toEqual({ ok: 1 });
    });
  });
});
