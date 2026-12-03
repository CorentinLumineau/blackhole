import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { withTempDir } from './lib/test-fixtures.ts';

// Only the offline branches are exercised: each case exits before the script downloads gitleaks.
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

describe('gitleaks-scan.sh offline guards', () => {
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

  test('a lookalike file name is not refused', () => {
    withTempDir('gitleaks-lookalike', (dir) => {
      const base = initRepo(dir);
      const head = commitFile(dir, 'docs/.gitleaksignore.bak');
      const r = scanPastGuards(dir, base, head);
      expect(r.stderr).not.toContain('refused');
      expect(r.status).toBe(CURL_STUB_EXIT);
    });
  });

  // Pinned digests are read from the script so a version bump needs no test edit.
  const pinnedSha = (platform: string): string => {
    const text = fs.readFileSync(SCRIPT_PATH, 'utf-8');
    const m = text.match(new RegExp(`PLATFORM=${platform}\\s+SHA256=(\\S+?)\\s*;;`));
    expect(m, `pinned SHA256 for ${platform}`).not.toBeNull();
    return m![1];
  };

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
      expect(r.stderr).toContain(`want ${pinnedSha('darwin_arm64')}`);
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
      expect(r.stderr).toContain(`want ${pinnedSha('linux_x64')}`);
    });
  });

  test('a matching digest passes the checksum guard and reaches tar extraction', () => {
    withTempDir('gitleaks-match', (dir) => {
      const base = initRepo(dir);
      const head = commitFile(dir, 'a.txt');
      const bin = stubBin(dir, ['Darwin', 'arm64'], {
        sha256sum: `echo "${pinnedSha('darwin_arm64')}  $1"`,
        // Records the call then fails, so the real gitleaks binary is never needed.
        tar: `echo "$@" > "${dir}/tar-args"; exit 99`,
      });
      const r = runStubbed(dir, base, head, bin);
      expect(r.status).not.toBe(3);
      expect(r.status).toBe(99);
      expect(fs.readFileSync(path.join(dir, 'tar-args'), 'utf-8')).toContain('-xzf');
      expect(fs.readFileSync(path.join(dir, 'curl-url'), 'utf-8')).toContain('darwin_arm64');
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
