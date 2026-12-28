import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { cleanGitEnv, IS_WINDOWS, withTempDir } from './lib/test-fixtures.ts';

const SETUP = path.join(import.meta.dir, 'setup-git-hooks.sh');
const INSTALL = path.join(import.meta.dir, 'install-hook.sh');

type Fixture = {
  repo: string;
  globalConfig: string;
  git: (...args: string[]) => string;
  setup: (cwd?: string) => { status: number | null; stdout: string; stderr: string };
  /** Every config file the setup could write, as one string. */
  configs: () => string;
  hooksPath: (cwd?: string) => string;
};

const withRepo = (fn: (f: Fixture) => void): void =>
  withTempDir('setup-git-hooks', (tmp) => {
    const dir = fs.realpathSync(tmp);
    const repo = path.join(dir, 'repo');
    const globalConfig = path.join(dir, 'global.gitconfig');
    fs.writeFileSync(globalConfig, '[user]\n\tname = fixture\n\temail = fixture@example.invalid\n');
    const env: NodeJS.ProcessEnv = { ...cleanGitEnv(), GIT_CONFIG_GLOBAL: globalConfig, GIT_CONFIG_NOSYSTEM: '1' };
    const git = (...args: string[]): string => {
      const r = spawnSync('git', args, { cwd: repo, encoding: 'utf-8', env });
      if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
      return r.stdout.trim();
    };
    fs.mkdirSync(path.join(repo, '.githooks'), { recursive: true });
    fs.mkdirSync(path.join(repo, 'sub'));
    fs.writeFileSync(path.join(repo, '.githooks', 'pre-push'), '#!/bin/sh\n', { mode: 0o755 });
    git('init', '-q', '-b', 'main');
    // A template directory of the machine may bring hooks of its own.
    fs.rmSync(path.join(repo, '.git', 'hooks'), { recursive: true, force: true });
    fs.mkdirSync(path.join(repo, '.git', 'hooks'));
    git('add', '-A');
    git('commit', '-q', '-m', 'base');
    const run = (cwd: string, ...args: string[]) => spawnSync(args[0], args.slice(1), { cwd, encoding: 'utf-8', env });
    fn({
      repo,
      globalConfig,
      git,
      setup: (cwd = repo) => run(cwd, 'sh', SETUP),
      configs: () => [path.join(repo, '.git', 'config'), globalConfig].map((file) => fs.readFileSync(file, 'utf-8')).join('\0'),
      hooksPath: (cwd = repo) => run(cwd, 'git', 'config', '--get', 'core.hooksPath').stdout.trim(),
    });
  });

const activeHook = (file: string): void => fs.writeFileSync(file, '#!/bin/sh\n', { mode: 0o755 });

// POSIX-only: the setup is an sh script and the cases depend on the executable bit.
describe.skipIf(IS_WINDOWS)('setup-git-hooks.sh', () => {
  test('sets the key once: a second run, also from a subdirectory, changes nothing', () => {
    withRepo(({ repo, setup, configs, hooksPath }) => {
      const first = setup();
      expect(first.status).toBe(0);
      expect(first.stdout).toContain('Undo: git config --local --unset core.hooksPath');
      expect(hooksPath()).toBe('.githooks');
      const before = configs();
      for (const cwd of [repo, path.join(repo, 'sub')]) {
        expect(setup(cwd)).toMatchObject({ status: 0, stdout: 'core.hooksPath is already .githooks\n' });
      }
      expect(configs()).toBe(before);
    });
  });

  const refuses = (f: Fixture, reason: string, cwd?: string): void => {
    const before = f.configs();
    const r = f.setup(cwd);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('refused, nothing changed');
    expect(r.stderr).toContain(reason);
    expect(f.configs()).toBe(before);
  };

  test('refuses another hooks path at any scope, an empty one included, and names where it is set', () => {
    withRepo((f) => {
      f.git('config', '--local', 'core.hooksPath', '.husky');
      refuses(f, 'local');
      f.git('config', '--local', 'core.hooksPath', '');
      refuses(f, 'core.hooksPath is already set');
      f.git('config', '--local', '--unset', 'core.hooksPath');
      f.git('config', '--global', 'core.hooksPath', '/elsewhere');
      refuses(f, f.globalConfig);
    });
  });

  test('refuses while a hook in the common hooks directory is active, also from a linked worktree', () => {
    withRepo((f) => {
      const hook = path.join(f.repo, '.git', 'hooks', 'pre-commit');
      activeHook(hook);
      refuses(f, `${hook} is active`);
      const linked = path.join(f.repo, '..', 'linked');
      f.git('worktree', 'add', '-q', '-b', 'linked', linked);
      refuses(f, `${hook} is active`, linked);
    });
  });

  test('ignores what git ignores: a sample and a hook that is not executable', () => {
    withRepo((f) => {
      activeHook(path.join(f.repo, '.git', 'hooks', 'pre-commit.sample'));
      fs.writeFileSync(path.join(f.repo, '.git', 'hooks', 'pre-push'), '#!/bin/sh\n', { mode: 0o644 });
      expect(f.setup().status).toBe(0);
    });
  });

  test('leaves the own hooks path of another worktree in force', () => {
    withRepo((f) => {
      const linked = path.join(f.repo, '..', 'linked');
      f.git('worktree', 'add', '-q', '-b', 'linked', linked);
      f.git('config', 'extensions.worktreeConfig', 'true');
      f.git('-C', linked, 'config', '--worktree', 'core.hooksPath', '/own');
      expect(f.setup().status).toBe(0);
      expect(f.hooksPath()).toBe('.githooks');
      expect(f.hooksPath(linked)).toBe('/own');
    });
  });

  test('refuses a checkout whose hook is missing or not executable', () => {
    withRepo((f) => {
      const hook = path.join(f.repo, '.githooks', 'pre-push');
      fs.chmodSync(hook, 0o644);
      refuses(f, 'no executable .githooks/pre-push');
      fs.rmSync(hook);
      refuses(f, 'no executable .githooks/pre-push');
    });
  });
});

describe.skipIf(IS_WINDOWS)('install-hook.sh', () => {
  test('writes the pre-commit hook, and refuses once core.hooksPath would make git ignore it', () => {
    withRepo(({ repo, git }) => {
      // The script takes its root from its own path.
      fs.mkdirSync(path.join(repo, 'scripts'));
      fs.copyFileSync(INSTALL, path.join(repo, 'scripts', 'install-hook.sh'));
      const hook = path.join(repo, '.git', 'hooks', 'pre-commit');
      const install = () => spawnSync('bash', [path.join(repo, 'scripts', 'install-hook.sh')], { cwd: repo, encoding: 'utf-8', env: { ...cleanGitEnv(), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } });
      expect(install().status).toBe(0);
      expect(fs.existsSync(hook)).toBe(true);

      fs.rmSync(hook);
      git('config', 'core.hooksPath', '.githooks');
      const r = install();
      expect(r.status).toBe(1);
      expect(r.stderr).toContain('core.hooksPath is set to another directory');
      expect(fs.existsSync(hook)).toBe(false);

      git('config', 'core.hooksPath', path.join(repo, '.git', 'hooks'));
      expect(install().status).toBe(0);
      expect(fs.existsSync(hook)).toBe(true);
    });
  });

  test('refuses a copy that has no repository of its own, and leaves the outer hook alone', () => {
    withRepo(({ repo }) => {
      const copy = path.join(repo, 'vendor', 'blackhole');
      fs.mkdirSync(path.join(copy, 'scripts'), { recursive: true });
      fs.copyFileSync(INSTALL, path.join(copy, 'scripts', 'install-hook.sh'));
      const outerHook = path.join(repo, '.git', 'hooks', 'pre-commit');
      activeHook(outerHook);
      const r = spawnSync('bash', [path.join(copy, 'scripts', 'install-hook.sh')], { cwd: copy, encoding: 'utf-8', env: { ...cleanGitEnv(), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } });
      expect(r.status).toBe(1);
      expect(r.stderr).toContain('is not the top level of a git repository');
      expect(fs.readFileSync(outerHook, 'utf-8')).toBe('#!/bin/sh\n');
    });
  });

  test('resolves the common hooks dir when run from a linked git worktree', () => {
    withRepo(({ repo, git }) => {
      const linked = path.join(repo, '..', 'linked');
      git('worktree', 'add', '-q', '-b', 'linked', linked);
      fs.mkdirSync(path.join(linked, 'scripts'));
      fs.copyFileSync(INSTALL, path.join(linked, 'scripts', 'install-hook.sh'));

      const commonHooks = path.join(repo, '.git', 'hooks');
      const hook = path.join(commonHooks, 'pre-commit');
      const install = () =>
        spawnSync('bash', [path.join(linked, 'scripts', 'install-hook.sh')], {
          cwd: linked,
          encoding: 'utf-8',
          env: { ...cleanGitEnv(), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
        });

      // (a) unset core.hooksPath installs pre-commit into the common hooks dir (even if missing)
      fs.rmSync(commonHooks, { recursive: true, force: true });
      const unsetRes = install();
      expect(unsetRes.status).toBe(0);
      expect(fs.existsSync(hook)).toBe(true);
      expect(fs.statSync(hook).mode & 0o111).not.toBe(0);

      // (b) core.hooksPath set to the common hooks dir succeeds (also when dir is absent)
      fs.rmSync(commonHooks, { recursive: true, force: true });
      git('config', 'core.hooksPath', commonHooks);
      const sameRes = install();
      expect(sameRes.status).toBe(0);
      expect(fs.existsSync(hook)).toBe(true);

      // (c) core.hooksPath set to a different directory still refuses with exit 1
      fs.rmSync(hook);
      git('config', 'core.hooksPath', '.githooks');
      const diffRes = install();
      expect(diffRes.status).toBe(1);
      expect(diffRes.stderr).toContain('core.hooksPath is set to another directory');
      expect(fs.existsSync(hook)).toBe(false);
    });
  });
});
