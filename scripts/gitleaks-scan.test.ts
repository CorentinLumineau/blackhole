import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { GITLEAKS_STUB_LEAK, IS_WINDOWS, stubGitleaks, withTempDir } from './lib/test-fixtures.ts';

// Nothing here touches the network: a case ends before the download, or runs with stubs for it.
const SCRIPT_PATH = path.join(import.meta.dir, 'gitleaks-scan.sh');

// Isolated from the developer's git config (hooks, signing) so fixture commits stay hermetic.
const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'fixture',
  GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
  GIT_COMMITTER_NAME: 'fixture',
  GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
};

const git = (dir: string, ...args: string[]): string => {
  const r = spawnSync('git', args, { cwd: dir, encoding: 'utf-8', env: GIT_ENV });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout.trim();
};

const commitFile = (dir: string, rel: string, content = 'x\n'): string => {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), content);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', `add ${rel}`);
  return git(dir, 'rev-parse', 'HEAD');
};

/** A repository with one base commit; returns its SHA. */
const initRepo = (dir: string): string => {
  git(dir, 'init', '-q');
  return commitFile(dir, 'README.md', 'base\n');
};

const scan = (dir: string, ...args: string[]) =>
  spawnSync('sh', [SCRIPT_PATH, ...args], { cwd: dir, encoding: 'utf-8', env: GIT_ENV });

// POSIX-only: spawns sh and /bin/sh with #!/bin/sh stubs to exercise scripts/gitleaks-scan.sh.
describe.skipIf(IS_WINDOWS)('gitleaks-scan.sh offline guards', () => {
  test('wrong argument count exits 2 with usage', () => {
    withTempDir('gitleaks-usage', (dir) => {
      const base = initRepo(dir);
      const r = scan(dir, base);
      expect(r.status).toBe(2);
      expect(r.stderr).toContain('usage:');
    });
  });

  test('an unknown base exits 2 with no merge-base', () => {
    withTempDir('gitleaks-nobase', (dir) => {
      const head = initRepo(dir);
      const r = scan(dir, '0000000000000000000000000000000000000001', head);
      expect(r.status).toBe(2);
      expect(r.stderr).toContain('no merge-base');
    });
  });

  for (const rel of ['.gitleaksignore', '.gitleaks.toml', 'sub/dir/.gitleaks.toml']) {
    test(`a range adding ${rel} is refused with exit 1`, () => {
      withTempDir('gitleaks-refuse', (dir) => {
        const base = initRepo(dir);
        const head = commitFile(dir, rel);
        const r = scan(dir, base, head);
        expect(r.status).toBe(1);
        expect(r.stderr).toContain('refused');
      });
    });
  }

  test('an allowlist file added then removed within the range is still refused', () => {
    withTempDir('gitleaks-addremove', (dir) => {
      const base = initRepo(dir);
      commitFile(dir, '.gitleaksignore');
      git(dir, 'rm', '-q', '.gitleaksignore');
      git(dir, 'commit', '-q', '-m', 'remove allowlist');
      const head = git(dir, 'rev-parse', 'HEAD');
      const r = scan(dir, base, head);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain('refused');
    });
  });

  // A range that passes the guards reaches the download; a curl stub that exits 9 stops it there,
  // so exit 9 proves the guards let the range through without touching the network.
  const CURL_STUB_EXIT = 9;
  const scanPastGuards = (dir: string, base: string, head: string) => {
    const bin = path.join(dir, '.stub-bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'curl'), `#!/bin/sh\nexit ${CURL_STUB_EXIT}\n`, { mode: 0o755 });
    return spawnSync('sh', [SCRIPT_PATH, base, head], {
      cwd: dir,
      encoding: 'utf-8',
      env: { ...GIT_ENV, PATH: `${bin}:${process.env.PATH}`, RUNNER_TEMP: dir },
    });
  };

  test('an allowlist file already on the base is outside the range and not refused', () => {
    withTempDir('gitleaks-onbase', (dir) => {
      initRepo(dir);
      const base = commitFile(dir, '.gitleaksignore');
      const head = commitFile(dir, 'src/a.txt');
      const r = scanPastGuards(dir, base, head);
      expect(r.stderr).not.toContain('refused');
      expect(r.status).toBe(CURL_STUB_EXIT);
    });
  });

  for (const rel of ['caf\u00e9/.gitleaksignore', 'a\\b/.gitleaks.toml', 'q"/.gitleaksignore']) {
    test(`a range adding git-quoted ${rel} is refused with exit 1`, () => {
      withTempDir('gitleaks-refuse-quoted', (dir) => {
        const base = initRepo(dir);
        const head = commitFile(dir, rel);
        const listed = git(dir, 'log', '--name-only', '--format=', `${base}..${head}`);
        expect(listed.startsWith('"') && listed.endsWith('"')).toBe(true);
        const r = scanPastGuards(dir, base, head);
        expect(r.status).toBe(1);
        expect(r.stderr).toContain('refused');
      });
    });
  }

  for (const rel of ['docs/.gitleaksignore.bak', 'caf\u00e9/.gitleaksignore.bak', 'caf\u00e9/x.gitleaksignore', '.gitleaksignore"', '".gitleaksignore']) {
    test(`a lookalike file name (${rel}) is not refused`, () => {
      withTempDir('gitleaks-lookalike', (dir) => {
        const base = initRepo(dir);
        const head = commitFile(dir, rel);
        const r = scanPastGuards(dir, base, head);
        expect(r.stderr).not.toContain('refused');
        expect(r.status).toBe(CURL_STUB_EXIT);
      });
    });
  }

  const fullScan = (dir: string, base: string, env: Record<string, string> = {}, programs: Record<string, string> = {}) =>
    runWithStub(dir, [base, git(dir, 'rev-parse', 'HEAD')], env, programs);
  const runWithStub = (dir: string, args: string[], env: Record<string, string> = {}, programs: Record<string, string> = {}) =>
    withTempDir('gitleaks-bin', (bin) => {
      stubGitleaks(bin);
      for (const [name, body] of Object.entries(programs)) fs.writeFileSync(path.join(bin, name), body, { mode: 0o755 });
      return spawnSync('sh', [SCRIPT_PATH, ...args], {
        cwd: dir,
        encoding: 'utf-8',
        env: { ...GIT_ENV, PATH: `${bin}:${process.env.PATH}`, RUNNER_TEMP: bin, ...env },
      });
    });
  const configEnv = (key: string, value: string) => ({ GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: key, GIT_CONFIG_VALUE_0: value });
  /** Merges `branches` into HEAD, with `files` as the hand edit of the merge commit. */
  const mergeCommit = (dir: string, branches: string[], files: Record<string, string>): void => {
    git(dir, 'merge', '-q', '--no-ff', '--no-commit', ...branches);
    for (const [rel, content] of Object.entries(files)) fs.writeFileSync(path.join(dir, rel), content);
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'merge');
  };
  const branchWith = (dir: string, name: string, from: string, rel: string, content?: string): void => {
    git(dir, 'switch', '-q', '-c', name, from);
    commitFile(dir, rel, content);
  };

  test('a clean range passes', () => {
    withTempDir('gitleaks-clean', (dir) => {
      const base = initRepo(dir);
      commitFile(dir, 'a.txt');
      expect(fullScan(dir, base).status).toBe(0);
    });
  });

  test('a clean move of more files than the rename limit passes', () => {
    withTempDir('gitleaks-rename-limit', (dir) => {
      initRepo(dir);
      commitFile(dir, 'a/1.txt', 'one\ntwo\nthree\n');
      const base = commitFile(dir, 'a/2.txt', 'four\nfive\nsix\n');
      git(dir, 'mv', 'a', 'b');
      fs.appendFileSync(path.join(dir, 'b/1.txt'), 'edit\n');
      fs.appendFileSync(path.join(dir, 'b/2.txt'), 'edit\n');
      git(dir, 'mv', 'b/1.txt', 'b/3.txt');
      git(dir, 'mv', 'b/2.txt', 'b/4.txt');
      git(dir, 'commit', '-q', '-a', '-m', 'move');
      const r = fullScan(dir, base, configEnv('diff.renameLimit', '1'));
      expect(r.stderr).toBe('');
      expect(r.status).toBe(0);
    });
  });

  test('a clean signed commit whose signature git cannot check passes, with log.showSignature on', () => {
    withTempDir('gitleaks-signature', (dir) => {
      const base = initRepo(dir);
      commitFile(dir, 'a.txt');
      const raw = path.join(dir, '.git', 'signed');
      const signature = 'gpgsig -----BEGIN SSH SIGNATURE-----\n AAAA\n -----END SSH SIGNATURE-----';
      fs.writeFileSync(raw, `${git(dir, 'cat-file', 'commit', 'HEAD').replace('\n\n', `\n${signature}\n\n`)}\n`);
      git(dir, 'reset', '-q', '--hard', git(dir, 'hash-object', '-t', 'commit', '-w', raw));
      const r = fullScan(dir, base, configEnv('log.showSignature', 'true'));
      expect(r.stderr).toBe('');
      expect(r.status).toBe(0);
    });
  });

  test('a clean range in the worktree of a bare clone passes, with safe.bareRepository=explicit', () => {
    withTempDir('gitleaks-bare', (dir) => {
      const src = path.join(dir, 'src');
      fs.mkdirSync(src);
      const base = initRepo(src);
      commitFile(src, 'a.txt');
      git(dir, 'clone', '-q', '--bare', 'src', 'bare.git');
      git(path.join(dir, 'bare.git'), 'worktree', 'add', '-q', '--detach', path.join(dir, 'tree'));
      expect(fullScan(path.join(dir, 'tree'), base, configEnv('safe.bareRepository', 'explicit')).status).toBe(0);
    });
  });

  test('a clean range passes, with a diff.orderFile that is relative to the work tree', () => {
    withTempDir('gitleaks-order', (dir) => {
      const base = initRepo(dir);
      commitFile(dir, 'order.txt');
      const r = fullScan(dir, base, configEnv('diff.orderFile', 'order.txt'));
      expect(r.stderr).toBe('');
      expect(r.status).toBe(0);
    });
  });

  test('a file whose name ends with a backslash exits 4, and other names that git quotes pass', () => {
    withTempDir('gitleaks-backslash', (dir) => {
      const base = initRepo(dir);
      for (const rel of ['a\\b', 'q"', 'w\\"', 'caf\u00e9']) commitFile(dir, rel);
      expect(fullScan(dir, base).status).toBe(0);
      commitFile(dir, 'foo\\');
      const r = fullScan(dir, base);
      expect(r.status).toBe(4);
      expect(r.stderr).toContain('ends with a backslash');
    });
  });

  describe('a secret is found in what git log leaves out by default', () => {
    const hidden: Record<string, { files: Record<string, string>; env?: Record<string, string> }> = {
      'a file with a -diff attribute': { files: { '.gitattributes': '*.dat -diff\n', 'a.dat': `${GITLEAKS_STUB_LEAK}\n` } },
      'a file with a NUL byte': { files: { 'a.dat': `x\0y\n${GITLEAKS_STUB_LEAK}\n` } },
      'a file a textconv masks': { files: { '.gitattributes': '*.env diff=mask\n', 'a.env': `${GITLEAKS_STUB_LEAK}\n` }, env: configEnv('diff.mask.textconv', 'sed s/.*/masked/') },
      'a file beside a malformed .gitattributes': { files: { '.gitattributes': '*.x @bad\n', 'a.txt': `${GITLEAKS_STUB_LEAK}\n` } },
      'a diff.dstPrefix that looks like a path of the ruleset': { files: { 'a.txt': `${GITLEAKS_STUB_LEAK}\n` }, env: configEnv('diff.dstPrefix', 'x/node_modules/') },
      'color.ui=always': { files: { 'a.txt': `${GITLEAKS_STUB_LEAK}\n` }, env: configEnv('color.ui', 'always') },
    };
    for (const [name, { files, env }] of Object.entries(hidden)) {
      test(name, () => {
        withTempDir('gitleaks-hidden', (dir) => {
          const base = initRepo(dir);
          for (const [rel, content] of Object.entries(files)) commitFile(dir, rel, content);
          expect(fullScan(dir, base, env).status).toBe(1);
        });
      });
    }

    test('a renamed file, whose old path may be one the ruleset allows', () => {
      withTempDir('gitleaks-rename', (dir) => {
        initRepo(dir);
        const base = commitFile(dir, 'package-lock.json', `${GITLEAKS_STUB_LEAK}\n`);
        git(dir, 'mv', 'package-lock.json', 'cfg.js');
        git(dir, 'commit', '-q', '-m', 'rename');
        expect(fullScan(dir, base).status).toBe(1);
      });
    });

    test('a commit below one whose message quotes a diff, with a format.pretty that does not indent it', () => {
      withTempDir('gitleaks-pretty', (dir) => {
        const base = initRepo(dir);
        commitFile(dir, 'a.txt', `${GITLEAKS_STUB_LEAK}\n`);
        fs.writeFileSync(path.join(dir, 'b.txt'), 'clean\n');
        git(dir, 'add', '-A');
        git(dir, 'commit', '-q', '-m', 'fix\n\ndiff --git a/quoted b/quoted');
        expect(fullScan(dir, base, configEnv('format.pretty', '%B')).status).toBe(1);
      });
    });

    test('a commit that a replace ref covers with a clean one', () => {
      withTempDir('gitleaks-replace', (dir) => {
        const base = initRepo(dir);
        const leaked = commitFile(dir, 'a.txt', `${GITLEAKS_STUB_LEAK}\n`);
        branchWith(dir, 'clean', base, 'a.txt', 'clean\n');
        const clean = git(dir, 'rev-parse', 'HEAD');
        git(dir, 'replace', leaked, clean);
        git(dir, 'switch', '-q', '--detach', leaked);
        expect(fullScan(dir, base).status).toBe(1);
      });
    });

    test('a root commit that is merged in, with log.showRoot off', () => {
      withTempDir('gitleaks-root', (dir) => {
        const base = initRepo(dir);
        const topic = git(dir, 'symbolic-ref', '--short', 'HEAD');
        git(dir, 'switch', '-q', '--orphan', 'other');
        commitFile(dir, 'other.txt', `${GITLEAKS_STUB_LEAK}\n`);
        git(dir, 'switch', '-q', topic);
        git(dir, 'merge', '-q', '--no-ff', '--allow-unrelated-histories', '-m', 'merge', 'other');
        expect(fullScan(dir, base, configEnv('log.showRoot', 'false')).status).toBe(1);
      });
    });

    test('a file outside the current directory, with diff.relative on', () => {
      withTempDir('gitleaks-relative', (dir) => {
        const base = initRepo(dir);
        commitFile(dir, 'sub/a.txt');
        commitFile(dir, 'b.txt', `${GITLEAKS_STUB_LEAK}\n`);
        expect(fullScan(path.join(dir, 'sub'), base, configEnv('diff.relative', 'true')).status).toBe(1);
      });
    });

    test('a commit that a graft cuts out of the history', () => {
      withTempDir('gitleaks-graft', (dir) => {
        const base = initRepo(dir);
        commitFile(dir, 'a.txt', `${GITLEAKS_STUB_LEAK}\n`);
        const head = commitFile(dir, 'a.txt', 'clean\n');
        fs.writeFileSync(path.join(dir, '.git', 'info', 'grafts'), `${head} ${base}\n`);
        expect(fullScan(dir, base, configEnv('advice.graftFileDeprecated', 'false')).status).toBe(1);
      });
    });

    for (const where of ['', '.git']) {
      test(`a finding that a .gitleaksignore in the ${where || 'work tree'} allows without being committed`, () => {
        withTempDir('gitleaks-untracked-ignore', (dir) => {
          const base = initRepo(dir);
          commitFile(dir, 'a.txt', `${GITLEAKS_STUB_LEAK}\n`);
          fs.writeFileSync(path.join(dir, where, '.gitleaksignore'), 'x\n');
          expect(fullScan(dir, base).status).toBe(1);
        });
      });
    }

    for (const parents of [2, 3]) {
      test(`the hand edit of a merge with ${parents} parents`, () => {
        withTempDir('gitleaks-merge', (dir) => {
          const base = initRepo(dir);
          const sides = Array.from({ length: parents - 1 }, (_, i) => `side${i}`);
          for (const side of sides) branchWith(dir, side, base, `${side}.txt`);
          branchWith(dir, 'topic', base, 'topic.txt');
          mergeCommit(dir, sides, { 'topic.txt': `${GITLEAKS_STUB_LEAK}\n` });
          expect(fullScan(dir, base).status).toBe(1);
        });
      });
    }
  });

  test('a merge of the base is not judged by what the base already holds', () => {
    withTempDir('gitleaks-merge-base', (dir) => {
      const fork = initRepo(dir);
      commitFile(dir, 'old.txt', `${GITLEAKS_STUB_LEAK}\n`);
      const base = commitFile(dir, '.gitleaksignore');
      branchWith(dir, 'topic', fork, 'topic.txt');
      mergeCommit(dir, [base], {});
      expect(fullScan(dir, base).status).toBe(0);
    });
  });

  test('an allowlist file added by the hand edit of a merge is refused', () => {
    withTempDir('gitleaks-merge-allowlist', (dir) => {
      const base = initRepo(dir);
      branchWith(dir, 'side', base, 'side.txt');
      branchWith(dir, 'topic', base, 'topic.txt');
      mergeCommit(dir, ['side'], { '.gitleaksignore': 'x\n' });
      const r = fullScan(dir, base);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain('refused');
    });
  });

  test('anything git prints on stderr while it reads the patches exits 4, not as a clean range', () => {
    withTempDir('gitleaks-git-error', (dir) => {
      const base = initRepo(dir);
      commitFile(dir, 'a.txt');
      const r = fullScan(dir, base, { GIT_TRACE: '1' });
      expect(r.status).toBe(4);
      expect(r.stderr).toContain('git could not read every patch');
    });
  });

  describe('--revs', () => {
    test('without a revision exits 2 with usage', () => {
      withTempDir('gitleaks-revs-usage', (dir) => {
        initRepo(dir);
        const r = scan(dir, '--revs');
        expect(r.status).toBe(2);
        expect(r.stderr).toContain('usage:');
      });
    });

    test('a revision git cannot read exits 4', () => {
      withTempDir('gitleaks-revs-unknown', (dir) => {
        const head = initRepo(dir);
        expect(runWithStub(dir, ['--revs', head, '--not', 'deadbeef']).status).toBe(4);
      });
    });

    test('scans the listed commits and no other one', () => {
      withTempDir('gitleaks-revs-range', (dir) => {
        const base = initRepo(dir);
        const leaked = commitFile(dir, 'a.txt', `${GITLEAKS_STUB_LEAK}\n`);
        const ignored = commitFile(dir, '.gitleaksignore');
        const head = commitFile(dir, 'b.txt');
        expect(runWithStub(dir, ['--revs', head, '--not', ignored]).status).toBe(0);
        expect(runWithStub(dir, ['--revs', leaked, '--not', base]).status).toBe(1);
        expect(runWithStub(dir, ['--revs', head, '--not', leaked]).stderr).toContain('refused');
      });
    });

    test('reads the root commit, also with log.showRoot off', () => {
      withTempDir('gitleaks-revs-root', (dir) => {
        git(dir, 'init', '-q');
        const root = commitFile(dir, 'a.txt', `${GITLEAKS_STUB_LEAK}\n`);
        expect(runWithStub(dir, ['--revs', root], configEnv('log.showRoot', 'false')).status).toBe(1);
      });
    });
  });

  for (const [step, command] of [['looks for merges', 'rev-list'], ['reads the patches', 'log -p']]) {
    test(`a git that is killed while it ${step} exits 4, not as a clean range`, () => {
      withTempDir('gitleaks-git-killed', (dir) => {
        const base = initRepo(dir);
        branchWith(dir, 'side', base, 'side.txt');
        branchWith(dir, 'topic', base, 'topic.txt');
        mergeCommit(dir, ['side'], { 'topic.txt': `${GITLEAKS_STUB_LEAK}\n` });
        const killed = `#!/bin/sh\ncase " $* " in *' ${command} '*) kill -9 $$ ;; esac\nexec "${Bun.which('git')}" "$@"\n`;
        expect(fullScan(dir, base, {}, { git: killed }).status).toBe(4);
      });
    });
  }

  // Platform and digest branches: every external command is a PATH stub, so nothing touches the network.
  const stubBin = (dir: string, uname: [string, string], extra: Record<string, string> = {}) => {
    const bin = path.join(dir, '.stub-bin');
    fs.mkdirSync(bin);
    const put = (name: string, body: string) => fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    put('uname', `case "$1" in -s) echo ${uname[0]};; -m) echo ${uname[1]};; *) echo ${uname[0]};; esac`);
    // curl -fsSL -o <archive> <url>: records the URL and writes a placeholder archive.
    put('curl', `echo "$4" > "${dir}/curl-url"; echo payload > "$3"`);
    for (const [name, body] of Object.entries(extra)) put(name, body);
    return bin;
  };
  const runStubbed = (dir: string, base: string, head: string, bin: string, onlyBin = false) =>
    spawnSync('/bin/sh', [SCRIPT_PATH, base, head], {
      cwd: dir,
      encoding: 'utf-8',
      env: { ...GIT_ENV, PATH: onlyBin ? bin : `${bin}:${process.env.PATH}`, RUNNER_TEMP: dir },
    });

  test('an unsupported platform exits 2 before any download', () => {
    withTempDir('gitleaks-platform', (dir) => {
      const base = initRepo(dir);
      const head = commitFile(dir, 'a.txt');
      const r = runStubbed(dir, base, head, stubBin(dir, ['Linux', 'aarch64']));
      expect(r.status).toBe(2);
      expect(r.stderr).toContain('unsupported platform: Linux-aarch64');
      expect(fs.existsSync(path.join(dir, 'curl-url'))).toBe(false);
    });
  });

  test('Darwin-arm64 downloads the darwin_arm64 archive and a wrong digest exits 3 naming the pin and the computed digest', () => {
    withTempDir('gitleaks-darwin', (dir) => {
      const base = initRepo(dir);
      const head = commitFile(dir, 'a.txt');
      const bin = stubBin(dir, ['Darwin', 'arm64'], { sha256sum: 'echo "feedface  $1"' });
      const r = runStubbed(dir, base, head, bin);
      expect(r.status).toBe(3);
      expect(fs.readFileSync(path.join(dir, 'curl-url'), 'utf-8')).toContain('gitleaks_8.28.0_darwin_arm64.tar.gz');
      expect(r.stderr).toContain('got feedface');
      expect(r.stderr).toContain('want d942f3ad147250c9edbaab3fed9e482f98d3b59ba10ae97b8d75647e3ade492c');
      expect(r.stderr).toContain('darwin_arm64');
    });
  });

  test('Linux-x86_64 pins the linux_x64 archive', () => {
    withTempDir('gitleaks-linux', (dir) => {
      const base = initRepo(dir);
      const head = commitFile(dir, 'a.txt');
      const bin = stubBin(dir, ['Linux', 'x86_64'], { sha256sum: 'echo "feedface  $1"' });
      const r = runStubbed(dir, base, head, bin);
      expect(r.status).toBe(3);
      expect(fs.readFileSync(path.join(dir, 'curl-url'), 'utf-8')).toContain('gitleaks_8.28.0_linux_x64.tar.gz');
      expect(r.stderr).toContain('want a65b5253807a68ac0cafa4414031fd740aeb55f54fb7e55f386acb52e6a840eb');
    });
  });

  test('without sha256sum on PATH the shasum -a 256 fallback computes the digest', () => {
    withTempDir('gitleaks-shasum', (dir) => {
      const base = initRepo(dir);
      const head = commitFile(dir, 'a.txt');
      const bin = stubBin(dir, ['Darwin', 'arm64'], { shasum: `echo "$@" > "${dir}/shasum-args"; echo "cafebabe  $3"` });
      // Only the stub dir plus the few real tools the script needs, so sha256sum is genuinely absent.
      for (const tool of ['git', 'grep', 'mktemp', 'rm', 'cat', 'sed']) {
        const real = Bun.which(tool);
        if (real) fs.symlinkSync(real, path.join(bin, tool));
      }
      const r = runStubbed(dir, base, head, bin, true);
      expect(r.status).toBe(3);
      expect(fs.readFileSync(path.join(dir, 'shasum-args'), 'utf-8')).toContain('-a 256');
      expect(r.stderr).toContain('got cafebabe');
    });
  });
});
