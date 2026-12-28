import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { findHotspots } from './hunt-hotspots.ts';
import type { ForgePr } from './lib/forge-adapter/types.ts';
import { makeTempDir } from './lib/fs.ts';
import { cleanGitEnv, runGit, withTempGitRepo } from './lib/test-fixtures.ts';

const BAND = { from: 10, to: 20 };
const NONE: ReadonlySet<number> = new Set();

/** A forge that knows these pull requests (null: closed unmerged), answers 404 for any other number and records what it was asked. */
const forgeOf = (prs: Record<number, string[] | null> = {}) => {
  const asked: number[] = [];
  return {
    asked,
    prList: async () => [],
    prView: async (n: number) => {
      asked.push(n);
      if (!(n in prs)) throw new Error(`gh api failed: HTTP 404: Not Found (pulls/${n})`);
      return { mergedAt: prs[n] ? '2026-01-01T00:00:00Z' : null } as ForgePr;
    },
    prFiles: async (n: number) => prs[n] ?? ['a', 'b'],
  };
};

const commitIn = (dir: string) => (subject: string, ...files: string[]) => {
  for (const file of files) {
    const full = path.join(dir, file);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.appendFileSync(full, `${subject}\n`);
  }
  runGit(dir, ['add', '-A']);
  runGit(dir, ['commit', '--quiet', '-m', subject]);
};

const inRepo = (fn: (dir: string, commit: ReturnType<typeof commitIn>) => Promise<void>) =>
  withTempGitRepo('hunt-hotspots-', async (dir) => {
    commitIn(dir)('chore: root', 'root');
    await fn(dir, commitIn(dir));
  });

describe('findHotspots', () => {
  test('counts each pull request of the band once per file, both edges included', () =>
    inRepo(async (dir, commit) => {
      commit('fix: before the band (#9)', 'near', 'hot');
      commit('fix: first number (#10)', 'near', 'hot', 'é');
      commit('fix: issue then pull request (#11) (#12)', 'near', 'é');
      commit('fix: again (#12)', 'near', 'hot');
      commit('fix: last number (#20)', 'hot', 'é');
      commit('fix: after the band (#21)', 'near', 'é');
      const forge = forgeOf();
      expect(await findHotspots(dir, 'HEAD', BAND, NONE, forge)).toEqual({ prs_read: [10, 12, 20], hotspots: [{ file: 'hot', prs: [10, 12, 20] }, { file: 'é', prs: [10, 12, 20] }] });
      expect(forge.asked).toEqual([11, 13, 14, 15, 16, 17, 18, 19]);
    }));

  test('adds the merged pull requests that only the forge knows, and lists the most touched file first', () =>
    inRepo(async (dir, commit) => {
      commit('fix: one (#12)', 'a', 'b');
      commit('fix: two (#13)', 'a', 'b');
      const forge = forgeOf({ 14: ['a', 'b'], 16: null, 20: ['b'] });
      expect(await findHotspots(dir, 'HEAD', BAND, NONE, forge)).toEqual({
        prs_read: [12, 13, 14, 20],
        hotspots: [{ file: 'b', prs: [12, 13, 14, 20] }, { file: 'a', prs: [12, 13, 14] }],
      });
    }));

  test('a subject that only names a number, or ends with a known issue, is no pull request', () =>
    inRepo(async (dir, commit) => {
      commit('fix: follow-up of (#12) on the parser', 'a');
      commit('fix: squash with the issue number alone (#13)', 'a');
      const forge = forgeOf({ 14: ['a'] });
      expect(await findHotspots(dir, 'HEAD', BAND, new Set([13]), forge)).toEqual({ prs_read: [14], hotspots: [] });
      expect(forge.asked).toContain(12);
      expect(forge.asked).not.toContain(13);
    }));

  test('the oldest commit of a shallow clone, which lists the whole tree, is read from the forge', () =>
    inRepo(async (dir, commit) => {
      commit('chore: seed', 'hot', 'cold');
      for (const n of [12, 13, 14]) commit(`fix: change (#${n})`, 'hot', `only-${n}`);
      const clone = path.join(makeTempDir('hunt-hotspots-shallow-'), 'clone');
      try {
        runGit(dir, ['clone', '--quiet', '--depth', '3', pathToFileURL(dir).href, clone]);
        const forge = forgeOf({ 12: ['hot', 'only-12'] });
        expect(await findHotspots(clone, 'HEAD', BAND, NONE, forge)).toEqual(await findHotspots(dir, 'HEAD', BAND, NONE, forgeOf()));
        expect(forge.asked).toContain(12);
      } finally {
        fs.rmSync(path.dirname(clone), { recursive: true, force: true });
      }
    }));

  test('a merge commit of GitHub counts, with the files of its whole branch', () =>
    inRepo(async (dir, commit) => {
      runGit(dir, ['checkout', '--quiet', '-b', 'topic']);
      commit('work in progress', 'a');
      commit('more work', 'b');
      runGit(dir, ['checkout', '--quiet', '-']);
      runGit(dir, ['merge', '--quiet', '--no-ff', '-m', 'Merge pull request #12 from acme/topic', 'topic']);
      for (const n of [13, 14]) commit(`fix: change (#${n})`, 'a', 'b');
      const forge = forgeOf();
      expect((await findHotspots(dir, 'HEAD', BAND, NONE, forge)).hotspots).toEqual([{ file: 'a', prs: [12, 13, 14] }, { file: 'b', prs: [12, 13, 14] }]);
      expect(forge.asked).not.toContain(12);
    }));

  test('detects hotspots across multiple real merge commits with divergent main commits and ignores repo log.diffMerges', () =>
    inRepo(async (dir, commit) => {
      const mergePr = (branch: string, mergeSubject: string, branchFiles: string[], mainFile?: string) => {
        runGit(dir, ['checkout', '--quiet', '-b', branch]);
        for (const [i, file] of branchFiles.entries()) commit(`${branch} step ${i + 1}`, file);
        runGit(dir, ['checkout', '--quiet', '-']);
        if (mainFile) commit(`chore: unrelated main work before ${branch}`, mainFile);
        runGit(dir, ['merge', '--quiet', '--no-ff', '-m', mergeSubject, branch]);
      };

      mergePr('pr-42', 'Merge pull request #42 from acme/pr-42', ['src/app.ts', 'src/only-42.ts'], 'src/main-a.ts');
      mergePr('pr-43', 'Merge pull request #43 from acme/pr-43', ['src/app.ts', 'src/shared.ts'], 'src/main-b.ts');
      mergePr('pr-44', "Merge pull request 'gitea work' (#44) from acme/pr-44", ['src/app.ts', 'src/shared.ts'], 'src/main-c.ts');
      commit('feat: squash follow-up (#45)', 'src/shared.ts');

      // Even when the repository sets log.diffMerges=off or combined, `-m` with `-c log.diffMerges=first-parent`
      // must still diff each merge commit against its first parent only and never attribute unrelated main files.
      for (const setting of ['off', 'combined', 'dense-combined', 'remerge']) {
        runGit(dir, ['config', 'log.diffMerges', setting]);
        const forge = forgeOf();
        expect(await findHotspots(dir, 'HEAD', { from: 42, to: 45 }, NONE, forge)).toEqual({
          prs_read: [42, 43, 44, 45],
          hotspots: [
            { file: 'src/app.ts', prs: [42, 43, 44] },
            { file: 'src/shared.ts', prs: [43, 44, 45] },
          ],
        });
        expect(forge.asked).toEqual([]);
      }
    }));

  test('a rename counts for both names, as it does on the forge', () =>
    inRepo(async (dir, commit) => {
      for (const n of [12, 13]) commit(`fix: change (#${n})`, 'old');
      runGit(dir, ['mv', 'old', 'new']);
      commit('refactor: rename (#14)');
      expect((await findHotspots(dir, 'HEAD', BAND, NONE, forgeOf())).hotspots).toEqual([{ file: 'old', prs: [12, 13, 14] }]);
    }));

  test('a repository that cannot be read fails the band, although each number answers 404', () =>
    inRepo(async (dir) => {
      const forge = { ...forgeOf(), prList: async () => Promise.reject(new Error('gh api failed: HTTP 404: Not Found (pulls)')) };
      await expect(findHotspots(dir, 'HEAD', BAND, NONE, forge)).rejects.toThrow('HTTP 404');
    }));

  test('a number that fails for another reason fails the band', () =>
    inRepo(async (dir) => {
      const forge = { ...forgeOf(), prView: async () => Promise.reject(new Error('gh api failed: HTTP 403: rate limit')) };
      await expect(findHotspots(dir, 'HEAD', BAND, NONE, forge)).rejects.toThrow('HTTP 403');
    }));
});

describe('the command', () => {
  const run = (...args: string[]) => spawnSync(process.execPath, [path.join(import.meta.dir, 'hunt-hotspots.ts'), ...args], { encoding: 'utf-8', env: cleanGitEnv() });

  const campaignIn = (dir: string, issues: number[]): string => {
    const campaign = path.join(dir, '.blackhole');
    fs.mkdirSync(campaign);
    fs.writeFileSync(path.join(campaign, 'config.json'), JSON.stringify({ repo: 'acme/widgets', forge: 'github' }));
    fs.writeFileSync(path.join(campaign, 'queue.json'), JSON.stringify({ issues: Object.fromEntries(issues.map((n) => [n, {}])) }));
    return campaign;
  };

  test.each([
    ['no band', []],
    ['a band above 100 numbers', ['--from', '1', '--to', '101']],
    ['a reversed band', ['--from', '20', '--to', '10']],
    ['an unknown flag', ['--from', '12', '--to', '14', '--min', '3']],
  ])('refuses %s', (_name, band) => {
    expect(run('--campaign-dir', '.blackhole', '--ref', 'HEAD', ...band)).toMatchObject({ status: 2, stdout: '' });
  });

  test('takes a band of 100 numbers', () =>
    inRepo(async (dir) => {
      const campaign = campaignIn(dir, Array.from({ length: 100 }, (_, i) => i + 1));
      expect(run('--campaign-dir', campaign, '--ref', 'HEAD', '--from', '1', '--to', '100')).toMatchObject({ status: 0, stdout: '{"prs_read":[],"hotspots":[]}\n' });
    }));

  test('prints the band of a campaign checkout, and exits 1 on a ref it cannot read', () =>
    inRepo(async (dir, commit) => {
      for (const n of [12, 13, 14]) commit(`fix: change (#${n})`, 'hot');
      const band = ['--campaign-dir', campaignIn(dir, [15]), '--from', '12', '--to', '15'];
      expect(run(...band, '--ref', 'HEAD')).toMatchObject({ status: 0, stdout: '{"prs_read":[12,13,14],"hotspots":[{"file":"hot","prs":[12,13,14]}]}\n' });
      expect(run(...band, '--ref', 'origin/absent')).toMatchObject({ status: 1, stdout: '' });
    }));
});
