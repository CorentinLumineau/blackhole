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
});
