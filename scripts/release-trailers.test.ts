import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { runGit, withTempGitRepo } from './lib/test-fixtures.ts';
import { main } from './release-trailers.ts';

const CLI = path.resolve(import.meta.dir, 'release-trailers.ts');

const run = (args: string[], cwd?: string) => spawnSync('bun', ['run', CLI, ...args], { cwd, encoding: 'utf-8' });

const commit = (dir: string, message: string) => runGit(dir, ['commit', '--allow-empty', '-q', '-m', message]);

describe('release-trailers CLI', () => {
  test('prints commits, trailers and the proposal for a per-pr repo', async () => {
    await withTempGitRepo('release-trailers-', async (dir) => {
      fs.mkdirSync(path.join(dir, '.blackhole'));
      fs.writeFileSync(path.join(dir, '.blackhole', 'config.json'), JSON.stringify({ release: { version_bump: 'per-pr' } }));
      commit(dir, 'fix: a\n\nRelease: immediate');
      commit(dir, 'feat: b\n\nRelease: immediate\nCloses: #2');
      commit(dir, 'chore: c');
      const result = run(['--repo-root', dir]);
      expect(result.status).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual({
        commits: 3,
        trailers: [
          { key: 'Release', count: 2 },
          { key: 'Closes', count: 1 },
        ],
        proposal: { bump: 'minor', reason: 'minor from: feat: b' },
      });
    });
  });

  test('a repo without a config file proposes none', async () => {
    await withTempGitRepo('release-trailers-', async (dir) => {
      commit(dir, 'feat: a');
      const out = JSON.parse(run(['--repo-root', dir]).stdout);
      expect(out.proposal.bump).toBe('none');
      expect(out.commits).toBe(1);
    });
  });

  test('a config file that does not parse is named', async () => {
    await withTempGitRepo('release-trailers-', async (dir) => {
      const config = path.join(dir, '.blackhole', 'config.json');
      fs.mkdirSync(path.dirname(config));
      fs.writeFileSync(config, '{ broken');
      const result = run(['--repo-root', dir]);
      expect(result.status).toBe(1);
      expect(result.stderr).toStartWith(`${config}: `);
    });
  });

  test('an unknown flag exits 1 with a message', () => {
    const result = run(['--bogus']);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Unknown argument: --bogus');
  });

  test('omitted --repo-root defaults to process.cwd()', async () => {
    await withTempGitRepo('release-trailers-', async (dir) => {
      commit(dir, 'feat: from-cwd');
      const result = run([], dir);
      expect(result.status).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual({
        commits: 1,
        trailers: [],
        proposal: { bump: 'none', reason: 'release.version_bump is at-cut: the cut bumps, not PRs' },
      });
    });
  });

  test.each([
    ['valueless --repo-root', ['--repo-root']],
    ['empty --repo-root', ['--repo-root', '']],
    ['whitespace --repo-root', ['--repo-root', '   ']],
    ['valueless --repo-root followed by --', ['--repo-root', '--']],
    ['repeated valueless --repo-root', ['--repo-root', '--repo-root']],
  ] as [string, string[]][])('%s exits 1 without falling back to cwd', async (_label, args) => {
    await withTempGitRepo('release-trailers-', async (dir) => {
      commit(dir, 'feat: should-not-scan');
      const result = run(args, dir);
      expect(result.status).toBe(1);
      expect(result.stdout).toBe('');
      expect(result.stderr).toContain('--repo-root requires a non-empty value');
    });
  });

  test('repeated --repo-root with an empty or valueless occurrence exits 1', async () => {
    await withTempGitRepo('release-trailers-', async (dir) => {
      commit(dir, 'feat: should-not-scan');
      for (const args of [
        ['--repo-root', '', '--repo-root', dir],
        ['--repo-root', dir, '--repo-root'],
      ]) {
        const result = run(args, dir);
        expect(result.status).toBe(1);
        expect(result.stdout).toBe('');
        expect(result.stderr).toContain('--repo-root requires a non-empty value');
      }
    });
  });

  test.each([
    ['stray positional', ['extra'], 'Unknown argument: extra'],
    ['short flag', ['-r', '.'], 'Unknown argument: -r'],
  ] as [string, string[], string][])('%s exits 1', async (_label, args, expected) => {
    await withTempGitRepo('release-trailers-', async (dir) => {
      commit(dir, 'feat: a');
      const result = run(args, dir);
      expect(result.status).toBe(1);
      expect(result.stdout).toBe('');
      expect(result.stderr).toContain(expected);
    });
  });

  test('bare end-of-options marker in argv throws', () => {
    expect(() => main(['--'])).toThrow('Unknown argument: --');
    expect(() => main(['--repo-root', '--'])).toThrow('--repo-root requires a non-empty value');
  });

  test('trailing positional after --repo-root exits 1', async () => {
    await withTempGitRepo('release-trailers-', async (dir) => {
      commit(dir, 'feat: a');
      const result = run(['--repo-root', dir, 'extra'], dir);
      expect(result.status).toBe(1);
      expect(result.stdout).toBe('');
      expect(result.stderr).toContain('Unknown argument: extra');
    });
  });
});
