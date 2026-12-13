import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { readReleaseDiscovery } from './release-discovery.ts';
import { runGit, withTempGitRepo } from './test-fixtures.ts';

const commit = (dir: string, message: string) => runGit(dir, ['commit', '--allow-empty', '-q', '-m', message]);

describe('readReleaseDiscovery', () => {
  test('returns the commit count, the trailers and the proposal for a per-pr repo', async () => {
    await withTempGitRepo('release-discovery-', async (dir) => {
      commit(dir, 'fix: a\n\nRelease: immediate');
      commit(dir, 'feat: b\n\nRelease: immediate\nCloses: #2');
      expect(readReleaseDiscovery(dir, 'per-pr')).toEqual({
        commits: 2,
        trailers: [
          { key: 'Release', count: 2 },
          { key: 'Closes', count: 1 },
        ],
        proposal: { bump: 'minor', reason: 'minor from: feat: b' },
      });
    });
  });

  test('an at-cut repo proposes none', async () => {
    await withTempGitRepo('release-discovery-', async (dir) => {
      commit(dir, 'feat: a');
      expect(readReleaseDiscovery(dir, 'at-cut').proposal.bump).toBe('none');
    });
  });

  test('throws outside a git repository', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'release-discovery-nogit-'));
    try {
      expect(() => readReleaseDiscovery(dir, 'at-cut')).toThrow();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
