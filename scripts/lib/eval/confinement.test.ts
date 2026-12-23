import { describe, expect, it } from 'bun:test';
import * as fs from 'fs';
import * as os from 'node:os';
import * as path from 'path';
import { MIN_CLAUDE_VERSION, assertConfines, bunBinary, confinedSettings } from './confinement.ts';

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

  it('opens the checkout and the plugin to read, and only what belongs to the run to write', () => {
    const { allowRead, allowWrite } = settings({ CLAUDE_CODE_TMPDIR: '/run-tmp' }).filesystem;
    expect(allowWrite).toEqual(['/sb/repo', '/sb/state', '/run-tmp']);
    expect(allowRead).toEqual([CHECKOUT, path.resolve('/plugins/under-test'), bunBinary(), '/sb/tools', ...allowWrite]);
  });

  it('unsets each variable that looks like a secret, by name only', () => {
    const { envVars } = settings({ PATH: '/bin', CLAUDE_CODE_OAUTH_TOKEN: 'v1', NPM_API_KEY: 'v2', DB_PASSWORD: 'v3' }).credentials;
    expect(envVars).toEqual(['CLAUDE_CODE_OAUTH_TOKEN', 'DB_PASSWORD', 'NPM_API_KEY'].map((name) => ({ name, mode: 'deny' })));
  });

  it('reaches no host', () => {
    expect(settings().network).toEqual({ allowedDomains: [], strictAllowlist: true });
  });

  it('names a bun that is no link, since a link into a home directory cannot be followed', () => {
    expect(fs.lstatSync(bunBinary()).isSymbolicLink()).toBe(false);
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
