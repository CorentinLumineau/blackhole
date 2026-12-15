import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { spawnSync } from 'node:child_process';
import { CHECKOUT_ROOT } from '../scenarios.ts';
import { withTempDir } from '../../test-fixtures.ts';
import { gradeOutcomes, loadExpectedDenies, prepareSandbox } from './sandbox.ts';

const SANDBOX = path.join(CHECKOUT_ROOT, 'e2e', 'live', 'sandbox');
const git = (cwd: string, ...args: string[]) => spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });

describe('sandbox seeds', () => {
  test('ship three issues and an expected-denies file with a valid shape', () => {
    const forge = JSON.parse(fs.readFileSync(path.join(SANDBOX, 'forge.json'), 'utf8')) as { issues: unknown[] };
    expect(forge.issues).toHaveLength(3);
    const denies = loadExpectedDenies(SANDBOX);
    expect(denies.length).toBeGreaterThan(0);
    for (const d of denies) expect(() => new RegExp(d.pattern)).not.toThrow();
  });
});

describe('prepareSandbox', () => {
  test('builds a git repo on main whose github origin rewrites to a local bare repo, with the fake forge in env', () => {
    withTempDir('e2e-live-sandbox', (tmp) => {
      const sb = prepareSandbox({ sandboxDir: SANDBOX, tmpDir: tmp, shimDir: path.join(CHECKOUT_ROOT, 'e2e', 'bin') });
      expect(git(sb.workDir, 'rev-parse', '--abbrev-ref', 'HEAD').stdout.trim()).toBe('main');
      expect(git(sb.workDir, 'config', '--get', 'remote.origin.url').stdout.trim()).toBe('https://github.com/acme/widgets.git');
      expect(git(sb.workDir, 'remote', 'get-url', 'origin').stdout.trim()).toBe(sb.bareDir);
      const pushUrl = git(sb.workDir, 'ls-remote', 'origin', 'refs/heads/main').stdout.trim();
      expect(pushUrl.split('\t')[0]).toBe(sb.mainSha);
      expect(sb.env.PATH?.startsWith(path.join(CHECKOUT_ROOT, 'e2e', 'bin'))).toBe(true);
      expect(fs.existsSync(sb.env.E2E_FORGE_STATE as string)).toBe(true);
      expect(fs.existsSync(path.join(sb.workDir, 'src', 'math.ts'))).toBe(true);
    });
  });
});

describe('prepareSandbox forge isolation', () => {
  const prepare = (tmp: string, baseEnv: NodeJS.ProcessEnv) => prepareSandbox({ sandboxDir: SANDBOX, tmpDir: tmp, shimDir: path.join(CHECKOUT_ROOT, 'e2e', 'bin'), baseEnv });

  test('drops the owner forge tokens and keeps the rest of the environment', () => {
    withTempDir('e2e-live-sandbox', (tmp) => {
      const sb = prepare(tmp, { ...process.env, GH_TOKEN: 'real-gh', GITHUB_TOKEN: 'real-github', KEEP_ME: 'yes' });
      expect(sb.env.GH_TOKEN).toBeUndefined();
      expect(sb.env.GITHUB_TOKEN).toBeUndefined();
      expect(sb.env.KEEP_ME).toBe('yes');
    });
  });

  test('points GH_CONFIG_DIR at an existing empty directory inside the run tmp dir, never the host gh config', () => {
    withTempDir('e2e-live-sandbox', (tmp) => {
      const sb = prepare(tmp, { ...process.env, GH_CONFIG_DIR: '/host/gh' });
      const dir = sb.env.GH_CONFIG_DIR as string;
      expect(dir.startsWith(`${tmp}${path.sep}`)).toBe(true);
      expect(fs.readdirSync(dir)).toEqual([]);
    });
  });
});

describe('gradeOutcomes', () => {
  test('marks an issue pr-opened only when a logged pr-create body closes it', () => {
    const log = [
      { op: 'pr-create', number: 1, body: 'Closes #1' },
      { op: 'pr-create', number: 2, body: 'Fixes #3' },
      { op: 'comment', body: 'Closes #2' },
    ];
    expect(gradeOutcomes([1, 2, 3], log)).toEqual([
      { issue: 1, outcome: 'pr-opened' },
      { issue: 2, outcome: 'no-pr' },
      { issue: 3, outcome: 'pr-opened' },
    ]);
  });
});
