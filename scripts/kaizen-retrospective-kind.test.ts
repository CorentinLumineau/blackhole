import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { cleanGitEnv, runGit, withTempGitRepo } from './lib/test-fixtures';

const root = path.resolve(import.meta.dirname, '..');
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf-8');

describe('a band is scanned only when its rows were read', () => {
  const kind = read('src/references/hunt/retrospective.md');

  test('the hotspot heuristic reads the pull requests of the band by number, never the newest ones', () => {
    expect(kind).not.toContain('gh pr list --state merged');
    expect(kind).toContain('repos/{owner}/{repo}/pulls/<n>');
    expect(kind).toContain('repos/{owner}/{repo}/pulls/<n>/files');
  });

  test('the local history command prints the pull requests it read and the files that enough of them touch', async () => {
    const command = kind.match(/```bash\n([\s\S]*?)```/)?.[1] ?? '';
    await withTempGitRepo('retrospective-band-', async (dir) => {
      const commit = (subject: string, ...files: string[]) => {
        for (const file of files) fs.appendFileSync(path.join(dir, file), `${subject}\n`);
        runGit(dir, ['add', '-A']);
        runGit(dir, ['commit', '--quiet', '-m', subject]);
      };
      commit('chore: before the band (#9)', 'hot', 'cold');
      commit('fix: first (#11) (#12)', 'hot', 'cold');
      commit('fix: second (#13)', 'hot', 'cold');
      commit('fix: names an issue (#14) in the middle', 'cold');
      runGit(dir, ['checkout', '--quiet', '-b', 'topic']);
      commit('work in progress', 'hot');
      runGit(dir, ['checkout', '--quiet', '-']);
      runGit(dir, ['merge', '--quiet', '--no-ff', '-m', 'Merge pull request #15 from someone/topic', 'topic']);
      runGit(dir, ['update-ref', 'refs/remotes/origin/trunk', 'HEAD']);
      commit('fix: only on this branch (#16)', 'hot');

      const read = (min: number) => {
        const filled = command.replace('<target_branch>', 'trunk').replace('<first>', '10').replace('<last>', '20').replace('min=3', `min=${min}`);
        const result = spawnSync('bash', ['-c', filled], { cwd: dir, encoding: 'utf-8', env: cleanGitEnv() });
        expect(result.stderr).toBe('');
        const [first, ...files] = result.stdout.trimEnd().split('\n');
        return [first, ...files.sort()];
      };
      expect(read(3)).toEqual(['read: 12 13 15', '3\thot']);
      expect(read(1)).toEqual(['read: 12 13 15', '2\tcold', '3\thot']);
    });
  });

  test('the hunter contract refuses a band whose rows were not fetched', () => {
    const row = read('src/references/worker-schemas.md').match(/^\| `territory\.bands_scanned` \|.*$/m)?.[0] ?? '';
    expect(row).toMatch(/only (a )?bands? (whose|the)/);
    expect(row).toContain('truncated');
    expect(read('src/agents/hunter.md')).toMatch(/truncated/);
  });
});
