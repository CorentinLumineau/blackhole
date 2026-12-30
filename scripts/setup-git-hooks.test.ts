import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { GENERATED_BUILD_PATHS } from './lib/build/paths.ts';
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

  const installHookIn = (repo: string): string => {
    fs.mkdirSync(path.join(repo, 'scripts'), { recursive: true });
    fs.copyFileSync(INSTALL, path.join(repo, 'scripts', 'install-hook.sh'));
    const r = spawnSync('bash', [path.join(repo, 'scripts', 'install-hook.sh')], {
      cwd: repo,
      encoding: 'utf-8',
      env: { ...cleanGitEnv(), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
    });
    if (r.status !== 0) throw new Error(`install-hook.sh failed: ${r.stderr}`);
    return path.join(repo, '.git', 'hooks', 'pre-commit');
  };

  const runHookWithStubBun = (repo: string, hook: string, bunBody: string, cwd: string = repo) => {
    const binDir = path.join(repo, '..', 'stub-bin');
    fs.mkdirSync(binDir, { recursive: true });
    const stubBun = path.join(binDir, 'bun');
    fs.writeFileSync(stubBun, `#!/usr/bin/env bash\nset -euo pipefail\n${bunBody}\n`, { mode: 0o755 });
    return spawnSync(hook, [], {
      cwd,
      encoding: 'utf-8',
      env: {
        ...cleanGitEnv(),
        PATH: `${binDir}:${process.env.PATH ?? '/usr/bin:/bin'}`,
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_NOSYSTEM: '1',
      },
    });
  };

  test('installed hook stages build outputs when other build paths are absent and leaves hand-maintained .claude files unstaged', () => {
    withRepo(({ repo, git }) => {
      const hook = installHookIn(repo);
      fs.mkdirSync(path.join(repo, 'src', 'skills', 'custom'), { recursive: true });
      fs.mkdirSync(path.join(repo, '.claude', 'skills', 'prj-local'), { recursive: true });
      fs.writeFileSync(path.join(repo, '.claude', 'CLAUDE.md'), 'hand-maintained\n');
      fs.writeFileSync(path.join(repo, '.claude', 'skills', 'prj-local', 'SKILL.md'), 'maintainer skill\n');

      // Stub build writes a subset of build paths (leaving .gemini-plugin/, references/, etc. absent).
      const r = runHookWithStubBun(
        repo,
        hook,
        [
          'mkdir -p agents plugins/blackhole plugins/blackhole-claude .agents/build workflows templates/status-dashboard .claude/skills/custom',
          'echo "# skill" > SKILL.md',
          'echo "# agent" > agents/a.md',
          'echo "{}" > plugins/blackhole/plugin.json',
          'echo "{}" > plugins/blackhole-claude/plugin.json',
          'echo "# gemini" > .agents/build/SKILL.md',
          'echo "// chain" > workflows/campaign-chains.js',
          'echo "<html></html>" > templates/status-dashboard/index.html',
          'echo "# custom" > .claude/skills/custom/SKILL.md',
        ].join('\n'),
      );

      expect(r.status).toBe(0);
      const staged = git('diff', '--cached', '--name-only').split('\n').filter(Boolean).sort();
      expect(staged).toEqual([
        '.agents/build/SKILL.md',
        '.claude/skills/custom/SKILL.md',
        'SKILL.md',
        'agents/a.md',
        'plugins/blackhole-claude/plugin.json',
        'plugins/blackhole/plugin.json',
        'templates/status-dashboard/index.html',
        'workflows/campaign-chains.js',
      ]);
    });
  });

  test('installed hook exits 0 when no build paths exist and stages deleted tracked build outputs', () => {
    withRepo(({ repo, git }) => {
      const hook = installHookIn(repo);

      // (a) No build paths exist on disk or in index — exits 0 cleanly (also guards bash 3.2 empty-array expansion).
      const emptyRes = runHookWithStubBun(repo, hook, ':');
      expect(emptyRes.status).toBe(0);
      expect(git('diff', '--cached', '--name-only')).toBe('');

      // (b) Previously tracked root file and directory removed by build are both staged as deletions.
      fs.writeFileSync(path.join(repo, 'SKILL.md'), 'old\n');
      fs.mkdirSync(path.join(repo, 'references'), { recursive: true });
      fs.writeFileSync(path.join(repo, 'references', 'old.md'), 'old ref\n');
      git('add', 'SKILL.md', 'references/old.md');
      git('commit', '--no-verify', '-q', '-m', 'add tracked build outputs');

      const delRes = runHookWithStubBun(repo, hook, 'rm -rf SKILL.md references');
      expect(delRes.status).toBe(0);
      const stagedStatus = git('diff', '--cached', '--name-status').split('\n').filter(Boolean).sort();
      expect(stagedStatus).toEqual(['D\tSKILL.md', 'D\treferences/old.md']);
    });
  });

  test('installed hook propagates real build and git add failures instead of swallowing them', () => {
    withRepo(({ repo }) => {
      const hook = installHookIn(repo);

      // (a) Failing build exits non-zero.
      const buildFail = runHookWithStubBun(repo, hook, 'echo "boom" >&2; exit 42');
      expect(buildFail.status).toBe(42);
      expect(buildFail.stderr).toContain('boom');

      // (b) Real git add failure (locked index) is surfaced instead of hidden by `2>/dev/null || true`.
      const indexLock = path.join(repo, '.git', 'index.lock');
      fs.writeFileSync(indexLock, 'locked\n');
      try {
        const addFail = runHookWithStubBun(repo, hook, 'echo "# skill" > SKILL.md');
        expect(addFail.status).not.toBe(0);
        expect(addFail.stderr).toContain('index.lock');
      } finally {
        fs.rmSync(indexLock, { force: true });
      }
    });
  });

  test('installed hook stages every path in GENERATED_BUILD_PATHS plus templates/status-dashboard/index.html', () => {
    withRepo(({ repo, git }) => {
      const hook = installHookIn(repo);
      const expectedPaths = [...GENERATED_BUILD_PATHS, 'templates/status-dashboard/index.html'];

      // Register any standalone skills represented under `.claude/skills/<name>/` in `src/skills/<name>/`.
      for (const entry of GENERATED_BUILD_PATHS) {
        const m = /^\.claude\/skills\/([^/]+)\/$/.exec(entry);
        if (m && m[1] !== 'blackhole' && m[1] !== 'shadcn') {
          fs.mkdirSync(path.join(repo, 'src', 'skills', m[1]), { recursive: true });
        }
      }

      const sampleFiles = expectedPaths.map((entry) => (entry.endsWith('/') ? `${entry}probe.txt` : entry));
      const writeLines = sampleFiles.map(
        (file) => `mkdir -p "${path.posix.dirname(file)}" && echo "built" > "${file}"`,
      );

      const r = runHookWithStubBun(repo, hook, writeLines.join('\n'));
      expect(r.status).toBe(0);
      const staged = git('diff', '--cached', '--name-only').split('\n').filter(Boolean).sort();
      expect(staged).toEqual([...sampleFiles].sort());
    });
  });
});
