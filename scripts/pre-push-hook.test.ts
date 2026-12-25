import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { cleanGitEnv, GITLEAKS_STUB_LEAK as LEAK, IS_WINDOWS, stubGitleaks, withTempDir } from './lib/test-fixtures.ts';

const HOOKS_DIR = path.join(import.meta.dir, '..', '.githooks');
const SCANNER = fs.readFileSync(path.join(import.meta.dir, 'gitleaks-scan.sh'), 'utf-8');

type Push = { status: number | null; stdout: string; stderr: string; scans: string[]; typechecks: string[] };

type Fixture = {
  /** The clone that is pushed from. */
  work: string;
  git: (...args: string[]) => string;
  commit: (files: Record<string, string>, message?: string) => string;
  push: (args: string[], over?: Record<string, string>) => Push;
  remoteSha: (ref: string, remote?: string) => string | null;
  addBareRemote: (name: string) => string;
};

const PROJECT = {
  '.gitignore': 'node_modules\n',
  'package.json': '{"scripts":{"typecheck":"tsc"}}\n',
  'bun.lock': '{}\n',
  'scripts/gitleaks-scan.sh': SCANNER,
};

/** A clone with the hook on, whose first commit is already on `main` of a bare `origin`. */
const withClone = (fn: (f: Fixture) => void, project: Record<string, string> = PROJECT): void =>
  withTempDir('pre-push-hook', (tmp) => {
    const dir = fs.realpathSync(tmp);
    const work = path.join(dir, 'work');
    const bin = path.join(dir, 'bin');
    const scanCalls = path.join(dir, 'scan-calls');
    const typecheckCalls = path.join(dir, 'typecheck-calls');
    fs.mkdirSync(bin);
    stubGitleaks(bin);
    fs.writeFileSync(
      path.join(bin, 'bun'),
      '#!/bin/sh\necho "$* GIT_DIR=${GIT_DIR-unset}" >> "$TYPECHECK_CALLS"\necho typecheck-chatter\nexit "$TYPECHECK_EXIT"\n',
      { mode: 0o755 },
    );
    const env: NodeJS.ProcessEnv = {
      ...cleanGitEnv(),
      PATH: `${bin}${path.delimiter}${process.env.PATH}`,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'fixture',
      GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
      GIT_COMMITTER_NAME: 'fixture',
      GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
      SCAN_CALLS: scanCalls,
      RUNNER_TEMP: dir,
      TYPECHECK_CALLS: typecheckCalls,
      TYPECHECK_EXIT: '0',
    };
    const git = (...args: string[]): string => {
      const r = spawnSync('git', args, { cwd: work, encoding: 'utf-8', env });
      if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
      return r.stdout.trim();
    };
    const commit: Fixture['commit'] = (files, message = 'change') => {
      for (const [rel, content] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(work, rel)), { recursive: true });
        fs.writeFileSync(path.join(work, rel), content);
      }
      git('add', '-A');
      git('commit', '-q', '-m', message);
      return git('rev-parse', 'HEAD');
    };
    const addBareRemote = (name: string): string => {
      const url = path.join(dir, `${name}.git`);
      git('init', '-q', '--bare', '-b', 'main', url);
      git('remote', 'add', name, url);
      return url;
    };
    const lines = (file: string): string[] => (fs.existsSync(file) ? fs.readFileSync(file, 'utf-8').trim().split('\n') : []);

    fs.mkdirSync(work);
    git('init', '-q', '-b', 'main');
    commit(project);
    fs.mkdirSync(path.join(work, 'node_modules'));
    addBareRemote('origin');
    git('push', '-q', 'origin', 'main');
    git('config', 'core.hooksPath', HOOKS_DIR);

    fn({
      work,
      git,
      commit,
      addBareRemote,
      push: (args, over = {}) => {
        fs.rmSync(scanCalls, { force: true });
        fs.rmSync(typecheckCalls, { force: true });
        const r = spawnSync('git', ['push', ...args], { cwd: work, encoding: 'utf-8', env: { ...env, ...over } });
        return { status: r.status, stdout: r.stdout, stderr: r.stderr, scans: lines(scanCalls), typechecks: lines(typecheckCalls) };
      },
      remoteSha: (ref, remote = 'origin') => git('ls-remote', path.join(dir, `${remote}.git`), ref).split('\t')[0] || null,
    });
  });

// POSIX-only: the hook, the scanner and the package manager stand-in are sh scripts.
describe.skipIf(IS_WINDOWS)('.githooks/pre-push', () => {
  test('is committed executable: git skips a hook that is not', () => {
    const r = spawnSync('git', ['ls-files', '-s', '.githooks/pre-push'], { cwd: path.dirname(HOOKS_DIR), encoding: 'utf-8', env: cleanGitEnv() });
    expect(r.stdout).toStartWith('100755 ');
  });

  describe('a clean push', () => {
    test('runs one scan of the new commits and one typecheck', () => {
      withClone(({ commit, push, remoteSha }) => {
        const head = commit({ 'a.ts': 'a\n' });
        const r = push(['origin', 'main']);
        expect(r.status).toBe(0);
        expect(r.scans).toHaveLength(1);
        expect(r.typechecks).toEqual(['run typecheck GIT_DIR=unset']);
        expect(remoteSha('refs/heads/main')).toBe(head);
      });
    });

    test('keeps the output of the checks out of stdout, which --porcelain callers parse', () => {
      withClone(({ commit, push }) => {
        commit({ 'a.ts': 'a\n' });
        const r = push(['--porcelain', 'origin', 'main']);
        expect(r.status).toBe(0);
        expect(r.stdout).not.toContain('chatter');
        expect(r.stderr).toContain('scanner-chatter');
        expect(r.stderr).toContain('typecheck-chatter');
      });
    });

    test('from a linked worktree, the typecheck sees no GIT_DIR', () => {
      withClone(({ work, git, push }) => {
        git('worktree', 'add', '-q', '-b', 'linked', '../linked');
        const linked = path.join(work, '..', 'linked');
        fs.mkdirSync(path.join(linked, 'node_modules'));
        fs.writeFileSync(path.join(linked, 'a.ts'), 'a\n');
        git('-C', linked, 'add', '-A');
        git('-C', linked, 'commit', '-q', '-m', 'change');
        const r = push(['origin', 'linked'], { GIT_WORK_TREE: linked, GIT_DIR: git('-C', linked, 'rev-parse', '--absolute-git-dir') });
        expect(r.status).toBe(0);
        expect(r.typechecks).toEqual(['run typecheck GIT_DIR=unset']);
      });
    });
  });

  describe('a secret refuses the push and leaves the remote as it was', () => {
    const refused = (f: Fixture, args: string[], ref: string, over?: Record<string, string>): void => {
      const before = f.remoteSha(ref);
      const r = f.push(args, over);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain('the secret scan did not pass');
      expect(r.typechecks).toEqual([]);
      expect(f.remoteSha(ref)).toBe(before);
    };

    test('in the pushed commit', () => {
      withClone((f) => {
        f.commit({ 'a.ts': `${LEAK}\n` });
        refused(f, ['origin', 'main'], 'refs/heads/main');
      });
    });

    test('added in one commit and deleted in the next', () => {
      withClone((f) => {
        f.commit({ 'a.ts': `${LEAK}\n` });
        f.commit({ 'a.ts': 'clean\n' });
        refused(f, ['origin', 'main'], 'refs/heads/main');
      });
    });

    test('in the second of two refs: nothing is sent for the first one either', () => {
      withClone((f) => {
        f.git('switch', '-q', '-c', 'one');
        f.commit({ 'a.ts': 'a\n' });
        f.git('switch', '-q', '-c', 'two', 'main');
        f.commit({ 'b.ts': `${LEAK}\n` });
        refused(f, ['origin', 'one', 'two'], 'refs/heads/two');
        expect(f.remoteSha('refs/heads/one')).toBeNull();
      });
    });

    test('in the root commit of a first push, also with log.showRoot off', () => {
      withClone((f) => {
        f.git('switch', '-q', '--orphan', 'fresh');
        f.commit({ ...PROJECT, 'a.ts': `${LEAK}\n` });
        f.addBareRemote('empty');
        refused(f, ['empty', 'fresh'], 'refs/heads/fresh');
        f.git('config', 'log.showRoot', 'false');
        refused(f, ['empty', 'fresh'], 'refs/heads/fresh');
      });
    });

    for (const source of ['HEAD^{/merge main into feat}', ':/retry 0 times']) {
      test(`in a commit that is pushed as "${source}", whose spaces end up in the input of the hook`, () => {
        withClone((f) => {
          f.git('switch', '-q', '-c', 'feat');
          f.commit({ 'a.ts': `${LEAK}\n` });
          f.git('commit', '-q', '--allow-empty', '-m', 'merge main into feat, retry 0 times');
          refused(f, ['origin', `${source}:refs/heads/new`], 'refs/heads/new');
        });
      });
    }

    test('only in what a merge commit changes by hand', () => {
      withClone((f) => {
        f.git('switch', '-q', '-c', 'side');
        f.commit({ 'side.ts': 's\n' });
        f.git('switch', '-q', 'main');
        f.commit({ 'main.ts': 'm\n' });
        expect(f.push(['origin', 'main', 'side']).status).toBe(0);
        f.git('merge', '-q', '--no-ff', '--no-commit', 'side');
        f.commit({ 'main.ts': `${LEAK}\n` }, 'merge');
        refused(f, ['origin', 'main'], 'refs/heads/main');
      });
    });

    test('in a commit that a replace ref covers with a clean one', () => {
      withClone((f) => {
        const leaked = f.commit({ 'a.ts': `${LEAK}\n` });
        f.git('switch', '-q', '-c', 'clean', 'main~1');
        const clean = f.commit({ 'a.ts': 'clean\n' });
        f.git('switch', '-q', 'main');
        f.git('replace', leaked, clean);
        refused(f, ['origin', `${leaked}:refs/heads/main`], 'refs/heads/main');
      });
    });

    test('already on the fetch remote, when the push URL is another one', () => {
      withClone((f) => {
        const url = f.addBareRemote('other');
        f.commit({ 'a.ts': `${LEAK}\n` });
        f.git('push', '-q', '--no-verify', 'origin', 'main');
        f.git('config', 'remote.origin.pushurl', url);
        const r = f.push(['origin', 'main']);
        expect(r.status).toBe(1);
        expect(f.remoteSha('refs/heads/main', 'other')).toBeNull();
      });
    });

    test('already on the old repository of a remote that now has another URL', () => {
      withClone((f) => {
        f.commit({ 'a.ts': `${LEAK}\n` });
        f.git('push', '-q', '--no-verify', 'origin', 'main');
        f.git('remote', 'set-url', 'origin', f.addBareRemote('other'));
        const r = f.push(['origin', 'main']);
        expect(r.status).toBe(1);
        expect(f.remoteSha('refs/heads/main', 'other')).toBeNull();
      });
    });

    test('forced over a remote commit that this clone never fetched', () => {
      withClone((f) => {
        const unknown = f.git('-C', path.join(f.work, '..', 'origin.git'), 'commit-tree', '-m', 'x', 'main^{tree}', '-p', 'main');
        f.git('-C', path.join(f.work, '..', 'origin.git'), 'update-ref', 'refs/heads/main', unknown);
        f.commit({ 'a.ts': `${LEAK}\n` });
        refused(f, ['--force', 'origin', 'main'], 'refs/heads/main');
      });
    });
  });

  describe('a remote whose branches are unknown refuses the push', () => {
    /** Pushes a leak to `origin` over a stand-in for ssh, on which the reads from number `failAt` on fail. */
    const pushOverSsh = (f: Fixture, failAt: number): Push => {
      const origin = path.join(f.work, '..', 'origin.git');
      const reads = path.join(f.work, '..', 'reads');
      const ssh = path.join(f.work, '..', 'bin', 'ssh-stub');
      fs.writeFileSync(
        ssh,
        `#!/bin/sh\ncase $2 in git-upload-pack*) echo >> "${reads}"; [ "$(wc -l < "${reads}")" -lt ${failAt} ] || exit 1 ;; esac\neval "git \${2#git-}"\n`,
        { mode: 0o755 },
      );
      return f.push([`ssh://user:hidden-word@host${origin}`, 'main'], { GIT_SSH: ssh, GIT_SSH_VARIANT: 'simple' });
    };

    for (const [step, failAt] of [['read', 1], ['fetch', 2]] as const) {
      test(`a failed ${step}, and the message holds no password`, () => {
        withClone((f) => {
          const bare = path.join(f.work, '..', 'origin.git');
          f.git('-C', bare, 'update-ref', 'refs/heads/other', f.git('-C', bare, 'commit-tree', '-m', 'x', 'main^{tree}'));
          const before = f.remoteSha('refs/heads/main');
          f.commit({ 'a.ts': `${LEAK}\n` });
          const r = pushOverSsh(f, failAt);
          expect(r.status).toBe(1);
          expect(r.stderr).toContain(`refused: cannot ${step} the branches of the remote`);
          expect(r.stderr).not.toContain('hidden-word');
          expect(f.remoteSha('refs/heads/main')).toBe(before);
        });
      });
    }

    test('an insteadOf rule that reads the push URL from another repository', () => {
      withClone((f) => {
        const [target, mirror] = [f.addBareRemote('target'), f.addBareRemote('mirror')];
        f.commit({ 'a.ts': `${LEAK}\n` });
        f.git('push', '-q', '--no-verify', 'mirror', 'main');
        f.git('config', `url.${target}.pushInsteadOf`, path.join(f.work, '..', 'origin.git'));
        f.git('config', `url.${mirror}.insteadOf`, target);
        const r = f.push(['origin', 'main']);
        expect(r.status).toBe(1);
        expect(r.stderr).toContain('an insteadOf rule');
        expect(f.git('--git-dir', target, 'for-each-ref')).toBe('');
      });
    });
  });

  for (const code of ['2', '3', '6']) {
    test(`a scanner that ends with exit ${code} refuses the push as not run, not as a finding`, () => {
      withClone(({ commit, push, remoteSha }) => {
        const before = remoteSha('refs/heads/main');
        commit({ 'a.ts': 'a\n' });
        const r = push(['origin', 'main'], { DOWNLOAD_EXIT: code });
        expect(r.status).toBe(1);
        expect(r.stderr).toContain(`could not run (exit ${code})`);
        expect(r.stderr).not.toContain('did not pass');
        expect(remoteSha('refs/heads/main')).toBe(before);
      });
    });
  }

  test('a failing typecheck refuses the push', () => {
    withClone(({ commit, push, remoteSha }) => {
      const before = remoteSha('refs/heads/main');
      commit({ 'a.ts': 'a\n' });
      const r = push(['origin', 'main'], { TYPECHECK_EXIT: '1' });
      expect(r.status).toBe(1);
      expect(r.stderr).toContain('refused: the typecheck failed');
      expect(remoteSha('refs/heads/main')).toBe(before);
    });
  });

  describe('a push with nothing to scan passes in silence', () => {
    const silent = (r: Push): void => {
      expect(r.status).toBe(0);
      expect(r.scans).toEqual([]);
      expect(r.typechecks).toEqual([]);
      expect(r.stderr).not.toContain('pre-push:');
    };

    test('a deletion, a tag on a published commit and an up-to-date branch', () => {
      withClone(({ git, push }) => {
        git('push', '-q', '--no-verify', 'origin', 'main:gone');
        silent(push(['origin', ':gone']));
        git('tag', 'v1');
        silent(push(['origin', 'v1']));
        git('branch', 'same');
        silent(push(['origin', 'same']));
      });
    });

    test('a commit with an empty tree, as a claim ref holds', () => {
      withClone(({ git, push }) => {
        const tree = git('hash-object', '-t', 'tree', '-w', '/dev/null');
        const claim = git('commit-tree', '-m', 'claim', tree);
        silent(push(['origin', `${claim}:refs/heads/claim`], { DOWNLOAD_EXIT: '6' }));
      });
    });

    test('an empty commit on a branch that is not checked out', () => {
      withClone(({ git, push }) => {
        silent(push(['origin', `${git('commit-tree', '-m', 'empty', '-p', 'main', 'main^{tree}')}:refs/heads/empty`]));
      });
    });
  });

  test('a branch that merges a published commit is not scanned for the files of that commit', () => {
    withClone(({ git, commit, push }) => {
      git('switch', '-q', '-c', 'feature');
      commit({ 'f.ts': 'f\n' });
      git('switch', '-q', 'main');
      commit({ '.gitleaksignore': 'x\n' });
      git('push', '-q', '--no-verify', 'origin', 'main');
      git('switch', '-q', 'feature');
      git('merge', '-q', '--no-ff', '-m', 'merge main', 'main');
      const r = push(['origin', 'feature']);
      expect(r.status).toBe(0);
      expect(r.scans).toHaveLength(1);
    });
  });

  test('an old finding is not reported again when the remote branch has moved on to a commit this clone lacks', () => {
    withClone(({ work, git, commit, push }) => {
      commit({ 'a.ts': `${LEAK}\n` });
      git('push', '-q', '--no-verify', 'origin', 'main');
      const bare = path.join(work, '..', 'origin.git');
      const next = git('-C', bare, 'commit-tree', '-m', 'next', 'main^{tree}', '-p', 'main');
      git('-C', bare, 'update-ref', 'refs/heads/main', next);
      git('switch', '-q', '-c', 'feature');
      commit({ 'b.ts': 'b\n' });
      const r = push(['origin', 'feature']);
      expect(r.status).toBe(0);
      expect(r.scans).toHaveLength(1);
      expect(git('for-each-ref', '--format=%(refname)', 'refs/remotes')).toBe('refs/remotes/origin/feature\nrefs/remotes/origin/main');
    });
  });

  test('a tag on a published commit does not bring the history of that commit into the scan', () => {
    withClone(({ git, commit, push }) => {
      git('branch', 'feature');
      commit({ 'a.ts': `${LEAK}\n` });
      commit({ 'a.ts': 'clean\n' });
      git('push', '-q', '--no-verify', 'origin', 'main');
      git('tag', 'v2');
      git('switch', '-q', 'feature');
      commit({ 'b.ts': 'b\n' });
      const r = push(['--tags', 'origin', 'feature']);
      expect(r.status).toBe(0);
      expect(r.scans).toHaveLength(1);
    });
  });

  test('several new refs are scanned in one run', () => {
    withClone(({ git, commit, push }) => {
      git('switch', '-q', '-c', 'one');
      commit({ 'a.ts': 'a\n' });
      git('tag', '-a', '-m', 'x', 'v1');
      git('switch', '-q', '-c', 'two', 'main');
      commit({ 'b.ts': 'b\n' });
      const r = push(['origin', 'one', 'two', 'v1']);
      expect(r.status).toBe(0);
      expect(r.scans).toHaveLength(1);
      expect(r.typechecks).toHaveLength(1);
      expect(r.stderr).toContain('typecheck NOT RUN for refs/heads/one');
    });
  });

  test('a tag on something that is not a commit is refused', () => {
    withClone(({ git, push }) => {
      git('tag', 'blob', git('rev-parse', 'main:package.json'));
      const r = push(['origin', 'blob']);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain('refs/tags/blob is not a commit');
    });
  });

  const { 'bun.lock': _lock, ...unlocked } = PROJECT;
  for (const [lockfile, manager] of [['bun.lockb', 'bun'], ['pnpm-lock.yaml', 'pnpm'], ['yarn.lock', 'yarn'], ['package-lock.json', 'npm']]) {
    test(`${lockfile} runs the typecheck with ${manager}`, () => {
      withClone(({ work, commit, push }) => {
        const bin = path.join(work, '..', 'bin');
        if (manager !== 'bun') fs.renameSync(path.join(bin, 'bun'), path.join(bin, manager));
        commit({ 'a.ts': 'a\n' });
        const r = push(['origin', 'main']);
        expect(r.status).toBe(0);
        expect(r.typechecks).toHaveLength(1);
      }, { ...unlocked, [lockfile]: '{}\n' });
    });
  }

  describe('a check that does not run says so', () => {
    const notRun = (r: Push, reason: string): void => {
      expect(r.status).toBe(0);
      expect(r.stderr).toContain(reason);
    };

    test('no scanner in the repository', () => {
      const { 'scripts/gitleaks-scan.sh': _scanner, ...rest } = PROJECT;
      withClone(({ commit, push }) => {
        commit({ 'a.ts': 'a\n' });
        const r = push(['origin', 'main']);
        notRun(r, 'secret scan NOT RUN: no scripts/gitleaks-scan.sh');
        expect(r.typechecks).toHaveLength(1);
      }, rest);
    });

    test('no lockfile, or a package manager that is not on PATH', () => {
      const { 'scripts/gitleaks-scan.sh': _scanner, ...rest } = unlocked;
      withClone(({ work, commit, push }) => {
        commit({ 'a.ts': 'a\n' });
        notRun(push(['origin', 'main']), 'typecheck NOT RUN: no lockfile names the package manager');
        commit({ 'bun.lock': '{}\n' });
        const tools = path.join(work, '..', 'tools');
        fs.mkdirSync(tools);
        for (const tool of ['cut', 'git', 'grep', 'sed', 'sh']) fs.symlinkSync(Bun.which(tool)!, path.join(tools, tool));
        notRun(push(['origin', 'main'], { PATH: tools }), 'typecheck NOT RUN: bun is not on PATH');
      }, rest);
    });

    test('an untracked file, or no installed dependencies', () => {
      withClone(({ work, commit, push }) => {
        commit({ 'a.ts': 'a\n' });
        fs.writeFileSync(path.join(work, 'stray.ts'), 's\n');
        const dirty = push(['origin', 'main:one']);
        notRun(dirty, 'typecheck NOT RUN: uncommitted or untracked files');
        fs.rmSync(path.join(work, 'stray.ts'));
        fs.rmSync(path.join(work, 'node_modules'), { recursive: true });
        commit({ 'b.ts': 'b\n' });
        const bare = push(['origin', 'main:two']);
        notRun(bare, 'typecheck NOT RUN: dependencies are not installed');
        expect([...dirty.typechecks, ...bare.typechecks]).toEqual([]);
      });
    });

    test('no typecheck script: a key of that name elsewhere does not count', () => {
      withClone(({ commit, push }) => {
        commit({ 'package.json': '{"jest":{"typecheck":{"enabled":true}}}\n' });
        const r = push(['origin', 'main']);
        notRun(r, 'typecheck NOT RUN: no typecheck script in package.json');
        expect(r.typechecks).toEqual([]);
      });
    });

    test('a commit that is not checked out, also when it is a clean merge', () => {
      withClone(({ git, commit, push }) => {
        git('switch', '-q', '-c', 'side');
        commit({ 'side.ts': 's\n' });
        git('switch', '-q', '-c', 'merged', 'main');
        commit({ 'm.ts': 'm\n' });
        git('push', '-q', '--no-verify', 'origin', 'side', 'merged');
        git('merge', '-q', '--no-ff', '-m', 'merge side', 'side');
        git('switch', '-q', 'main');
        const r = push(['origin', 'merged'], { TYPECHECK_EXIT: '1' });
        notRun(r, 'typecheck NOT RUN for refs/heads/merged: it is not the checked-out commit');
        expect(r.typechecks).toEqual([]);
      });
    });
  });
});
