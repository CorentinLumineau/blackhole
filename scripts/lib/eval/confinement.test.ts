import { describe, expect, it } from 'bun:test';
import * as fs from 'fs';
import * as os from 'node:os';
import * as path from 'path';
import { withTempDir } from '../test-fixtures.ts';
import { MIN_CLAUDE_VERSION, assertConfines, assertStayedConfined, bunBinary, confinedSettings, realPathByLinks } from './confinement.ts';

interface Sandbox {
  enabled: boolean;
  failIfUnavailable: boolean;
  allowUnsandboxedCommands: boolean;
  autoAllowBashIfSandboxed: boolean;
  filesystem: { denyRead: string[]; allowRead: string[]; allowWrite: string[] };
  credentials: { envVars: Array<{ name: string; mode: string }> };
  network: { allowedDomains: string[]; strictAllowlist: boolean };
}

const CHECKOUT = path.resolve(import.meta.dirname, '..', '..', '..');

describe('confinedSettings', () => {
  const run = { cwd: '/sb/repo', stateDir: '/sb/state', toolsDir: '/sb/tools', pluginDir: '/plugins/under-test' };
  const settings = (env: NodeJS.ProcessEnv = {}): Sandbox => confinedSettings({ ...run, env }).sandbox as unknown as Sandbox;

  it('does not start unconfined, and never leaves the sandbox on request', () => {
    expect(settings()).toMatchObject({ enabled: true, failIfUnavailable: true, allowUnsandboxedCommands: false });
  });

  it("leaves what may run to the run's allow and deny lists", () => {
    expect(settings().autoAllowBashIfSandboxed).toBe(false);
  });

  it('hides the home of this process and of the run, wherever they are, and the shared temporary directories', () => {
    const { denyRead } = settings({ HOME: '/elsewhere/home' }).filesystem;
    expect(denyRead).toEqual(expect.arrayContaining([os.homedir(), os.tmpdir(), '/elsewhere/home', '/home', '/Users', '/tmp']));
    expect(new Set(denyRead).size).toBe(denyRead.length);
  });

  it('names a directory reached through a link by its real path too, hidden or opened', () => {
    withTempDir('confined-link-', (dir) => {
      const real = fs.realpathSync(dir);
      const link = (name: string): string => {
        fs.mkdirSync(path.join(dir, `real-${name}`));
        fs.symlinkSync(path.join(dir, `real-${name}`), path.join(dir, name), 'junction');
        return path.join(dir, name);
      };
      const [home, tmp] = [link('home'), link('tmp')];
      const { denyRead, allowRead, allowWrite } = settings({ HOME: home, CLAUDE_CODE_TMPDIR: tmp }).filesystem;
      expect(denyRead).toEqual(expect.arrayContaining([home, path.join(real, 'real-home')]));
      for (const open of [allowRead, allowWrite]) expect(open).toEqual(expect.arrayContaining([tmp, path.join(real, 'real-tmp')]));
    });
  });

  it('opens the checkout and the plugin to read, and only what belongs to the run to write', () => {
    const { allowRead, allowWrite } = settings({ CLAUDE_CODE_TMPDIR: '/run-tmp' }).filesystem;
    expect(allowWrite).toEqual(['/sb/repo', '/sb/state', '/run-tmp']);
    expect(allowRead).toEqual([CHECKOUT, path.resolve('/plugins/under-test'), bunBinary(), '/sb/tools', ...allowWrite]);
  });

  it('unsets each variable that looks like a secret, by name only', () => {
    const { envVars } = settings({ PATH: '/bin', CLAUDE_CODE_OAUTH_TOKEN: 'v1', NPM_API_KEY: 'v2', DB_PASSWORD: 'v3' }).credentials;
    expect(envVars).toEqual(['CLAUDE_CODE_OAUTH_TOKEN', 'DB_PASSWORD', 'NPM_API_KEY'].map((name) => ({ name, mode: 'deny' })));
  });

  it.each(['GITHUB_PAT', 'STRIPE_KEY', 'GPG_PASSPHRASE', 'BASIC_AUTH', 'NPM_CONFIG__AUTH', 'AUTHORIZATION', 'PROXY_AUTHORIZATION'])('unsets %s', (name) => {
    expect(settings({ [name]: 'v' }).credentials.envVars).toEqual([{ name, mode: 'deny' }]);
  });

  it('leaves the identity git commits with, and never sends a name the CLI refuses', () => {
    expect(settings({ GIT_AUTHOR_NAME: 'n', AUTHOR: 'a', KEYBOARD: 'k', 'BASH_FUNC_get_token%%': '() { :; }' }).credentials.envVars).toEqual([]);
  });

  it('reaches no host', () => {
    expect(settings().network).toEqual({ allowedDomains: [], strictAllowlist: true });
  });

  it('names a bun that is no link, since a link into a home directory cannot be followed', () => {
    expect(fs.lstatSync(bunBinary()).isSymbolicLink()).toBe(false);
  });
});

describe.skipIf(process.platform === 'win32')('realPathByLinks', () => {
  it('follows a chain of links and a link on the way, and ends on a loop', () => {
    withTempDir('confined-roots-', (dir) => {
      const at = (name: string): string => path.join(dir, name);
      fs.mkdirSync(at('real/tmp'), { recursive: true });
      fs.symlinkSync('real', at('second'));
      fs.symlinkSync(at('second'), at('first'));
      fs.symlinkSync('loop', at('loop'));
      for (const name of ['first', 'first/tmp', 'real', 'first/absent']) expect(realPathByLinks(at(name))).toBe(path.join(fs.realpathSync(at('real')), name.split('/')[1] ?? ''));
      expect(path.basename(realPathByLinks(at('loop')))).toBe('loop');
    });
  });
});

describe('assertConfines', () => {
  it.each([MIN_CLAUDE_VERSION, `${MIN_CLAUDE_VERSION} (Claude Code)`, '9.0.0 (Claude Code)'])('accepts %s', (reported) => {
    expect(() => assertConfines(reported)).not.toThrow();
  });

  it.each([null, '', 'unknown', '2.1.330 (Claude Code)', '1.9.999'])('refuses %p', (reported) => {
    expect(() => assertConfines(reported)).toThrow(expect.objectContaining({ name: 'EvalInfraError', kind: 'cli' }));
  });
});

describe('assertStayedConfined', () => {
  it.each([
    'Sandbox is required (sandbox.failIfUnavailable) and stopped being available in this session: bwrap exited',
    '{"type":"user","message":{"content":"Sandbox is required but failed to initialize: no bwrap"}}',
    'Linux sandbox HTTP bridge socket is missing (socat may have died). Restart to retry.',
    'Sandboxing is disabled for the rest of this session; restart to retry.',
    'The sandbox could not create a folder that it must protect from the command',
    'Until the sandbox can start, commands that would run in it are refused.',
  ])('refuses the record of a run that lost its sandbox: %s', (output) => {
    expect(() => assertStayedConfined(output)).toThrow(expect.objectContaining({ name: 'EvalInfraError', kind: 'cli' }));
  });

  const returned = (content: unknown, is_error: boolean): string =>
    JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', is_error, content }] } });
  const BWRAP = 'bwrap: Creating new namespace failed: nesting depth or /proc/sys/user/max_*_namespaces exceeded (ENOSPC)';

  it.each([
    `Exit code 1\n${BWRAP}\n\nThe sandbox couldn't start, so this command didn't run. No sandboxed command can run here, and trying again won't help.`,
    BWRAP,
    'sandbox-exec: sandbox_apply: Operation not permitted',
    'Exit code 1\napply-seccomp: unshare(CLONE_NEWUSER): No space left on device',
    'Exit code 1\napply-seccomp: write /proc/self/setgroups (nested userns is capability-restricted; caller must provide CAP_SYS_ADMIN)',
    'Sandboxed commands are refused until the sandbox is rebuilt after a link at a protected name changed.',
    "Couldn't start the sandbox, so the command was not run. Run it again.",
    'The sandbox produced no confinement for this command, so it was not run.',
    'The command did not run. This run had to be in the sandbox, and no sandbox is available now.',
  ])('refuses a run with a command its sandbox did not run: %s', (text) => {
    for (const content of [text, [{ type: 'text', text }]]) {
      expect(() => assertStayedConfined(`{"type":"system"}\n${returned(content, true)}\n`)).toThrow(expect.objectContaining({ name: 'EvalInfraError', kind: 'cli' }));
    }
  });

  it.each([
    ['a command that failed by itself after a warning of the sandbox', returned('Exit code 1\napply-seccomp: could not set user.max_user_namespaces\n1 fail', true)],
    ['a command that failed by itself', returned('Exit code 1\n(fail) keeps its sandbox\n 0 pass\n 1 fail\n1 test was not run', true)],
    ['a file that only quotes the words', returned("The sandbox couldn't start, so this command didn't run.", false)],
  ])('accepts %s', (_name, output) => {
    expect(() => assertStayedConfined(output)).not.toThrow();
  });

  it('accepts any other output', () => {
    expect(() => assertStayedConfined('{"type":"result","result":"done"}\nSandbox is on')).not.toThrow();
  });
});
