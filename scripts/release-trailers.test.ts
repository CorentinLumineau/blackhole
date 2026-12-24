import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { runGit, withTempGitRepo } from './lib/test-fixtures.ts';

const CLI = path.resolve(import.meta.dir, 'release-trailers.ts');

const run = (args: string[]) => spawnSync('bun', ['run', CLI, ...args], { encoding: 'utf-8' });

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
});
