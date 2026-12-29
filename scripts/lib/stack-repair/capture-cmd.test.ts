import { describe, expect, spyOn, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import * as ghCli from '../forge-adapter/cli.ts';
import type { GitRunner } from '../stack-merge.ts';
import { runGit, withTempDir } from '../test-fixtures.ts';
import { capture } from './capture-cmd.ts';

const SHA = 'a'.repeat(40);
const gitCommitFlags = ['-c', 'user.name=campaign', '-c', 'user.email=campaign@example.invalid', '-c', 'commit.gpgsign=false'];

const stubGit = (revMap: Record<string, string>): GitRunner => (_root, args) => {
  if (args[0] === 'rev-parse') {
    const ref = args.at(-1)!.replace(/\^\{commit\}$/, '');
    const hit = revMap[ref];
    return hit ? { ok: true, code: 0, stdout: `${hit}\n`, stderr: '' } : { ok: false, code: 1, stdout: '', stderr: '' };
  }
  return { ok: false, code: 1, stdout: '', stderr: '' };
};

describe('capture', () => {
  test('dry run resolves tip without mutating queue.json, and --apply writes all four edge fields with an archive snapshot', () => {
    withTempDir('capture-cmd-', (dir) => {
      const queuePath = path.join(dir, 'queue.json');
      const initial = JSON.stringify({ issues: { '1': { status: 'in-flight', pr: 11 }, '2': { status: 'ready', pr: 22 } } });
      fs.writeFileSync(queuePath, initial);
      const git = stubGit({ 'origin/blackhole/issue-1': SHA });
      const logs: string[] = [];
      const spy = spyOn(console, 'log').mockImplementation((m: string) => void logs.push(m));
      try {
        expect(capture({ queue: queuePath, 'repo-root': dir, 'child-issue': '2', 'parent-issue': '1' }, () => null, git)).toBe(0);
        expect(JSON.parse(fs.readFileSync(queuePath, 'utf-8')).issues['2'].parent_tip_sha).toBeUndefined();

        expect(
          capture({ queue: queuePath, 'repo-root': dir, 'child-issue': '2', 'parent-issue': '1', apply: true }, () => null, git),
        ).toBe(0);
        expect(JSON.parse(fs.readFileSync(queuePath, 'utf-8')).issues['2']).toMatchObject({
          stacked_on: 1,
          stacked_on_pr: 11,
          parent_branch: 'blackhole/issue-1',
          parent_tip_sha: SHA,
        });
        const archiveDir = path.join(dir, 'archive');
        const snaps = fs.readdirSync(archiveDir).filter((name) => /^queue-.*\.json$/.test(name));
        expect(snaps).toHaveLength(1);
        expect(fs.readFileSync(path.join(archiveDir, snaps[0]!), 'utf-8')).toBe(initial);
      } finally {
        spy.mockRestore();
      }
    });
  });

  test('--apply fails and leaves queue.json unchanged when installStateFile refuses a stale tracked .blackhole checkout', () => {
    withTempDir('capture-cmd-stale-', (dir) => {
      const origin = path.join(dir, 'origin.git');
      const repo = path.join(dir, 'repo');
      const other = path.join(dir, 'other');
      fs.mkdirSync(origin, { recursive: true });
      fs.mkdirSync(repo, { recursive: true });
      runGit(origin, ['init', '-q', '--bare', '-b', 'main']);
      runGit(repo, ['init', '-q', '-b', 'main']);
      runGit(repo, ['remote', 'add', 'origin', origin]);
      const stateDir = path.join(repo, '.blackhole');
      const queuePath = path.join(stateDir, 'queue.json');
      const initial = JSON.stringify({ issues: { '1': { status: 'in-flight', pr: 11 }, '2': { status: 'ready', pr: 22 } } });
      fs.mkdirSync(stateDir, { recursive: true });
      fs.writeFileSync(queuePath, initial);
      runGit(repo, ['add', '.blackhole']);
      runGit(repo, [...gitCommitFlags, 'commit', '-q', '-m', 'track state']);
      runGit(repo, ['push', '-q', 'origin', 'main']);

      runGit(dir, ['clone', '-q', origin, other]);
      fs.writeFileSync(
        path.join(other, '.blackhole', 'queue.json'),
        JSON.stringify({ issues: { '1': { status: 'in-flight', pr: 11 }, '2': { status: 'ready', pr: 22 }, '3': { status: 'ready' } } }),
      );
      runGit(other, [...gitCommitFlags, 'commit', '-q', '-am', 'advance state']);
      runGit(other, ['push', '-q', 'origin', 'main']);

      const errs: string[] = [];
      const spies = [
        spyOn(console, 'log').mockImplementation(() => {}),
        spyOn(console, 'error').mockImplementation((m: string) => void errs.push(m)),
      ];
      try {
        expect(
          capture(
            { queue: queuePath, 'repo-root': repo, 'child-issue': '2', 'parent-issue': '1', apply: true },
            () => null,
            stubGit({ 'origin/blackhole/issue-1': SHA }),
          ),
        ).toBe(1);
        expect(fs.readFileSync(queuePath, 'utf-8')).toBe(initial);
        expect(errs.join('\n')).toContain('state-write-guard refused install:');
        expect(errs.join('\n')).toContain('behind origin/main');
      } finally {
        for (const s of spies) s.mockRestore();
      }
    });
  });

  test('fails closed on dash-leading branch, unresolvable branch, or child absent from queue', () => {
    withTempDir('capture-cmd-err-', (dir) => {
      const queuePath = path.join(dir, 'queue.json');
      fs.writeFileSync(queuePath, JSON.stringify({ issues: { '1': { status: 'in-flight', pr: 11 } } }));
      const errs: string[] = [];
      const spies = [
        spyOn(console, 'log').mockImplementation(() => {}),
        spyOn(console, 'error').mockImplementation((m: string) => void errs.push(m)),
      ];
      try {
        expect(
          capture(
            { queue: queuePath, 'repo-root': dir, 'child-issue': '2', 'parent-issue': '1', 'parent-branch': '-bad' },
            () => null,
            stubGit({ '-bad': SHA }),
          ),
        ).toBe(1);
        expect(
          capture(
            { queue: queuePath, 'repo-root': dir, 'child-issue': '2', 'parent-issue': '1', apply: true },
            () => null,
            stubGit({ 'blackhole/issue-1': SHA }),
          ),
        ).toBe(1);
        expect(errs.join('\n')).toContain('issue #2 is not in');
      } finally {
        for (const s of spies) s.mockRestore();
      }
    });
  });

  test('logs lossless or warning when --repo-slug is provided', () => {
    withTempDir('capture-cmd-warn-', (dir) => {
      const queuePath = path.join(dir, 'queue.json');
      fs.writeFileSync(queuePath, JSON.stringify({ issues: { '1': { pr: 11 }, '2': { pr: 22 } } }));
      const logs: string[] = [];
      const spies = [
        spyOn(console, 'log').mockImplementation((m: string) => void logs.push(m)),
        spyOn(ghCli, 'runGhApi').mockReturnValue({
          status: 0,
          stdout: JSON.stringify({ allow_squash_merge: true, allow_merge_commit: false }),
          stderr: '',
          error: null,
        }),
      ];
      try {
        expect(
          capture(
            { queue: queuePath, 'repo-root': dir, 'repo-slug': 'o/r', 'child-issue': '2', 'parent-issue': '1' },
            () => null,
            stubGit({ 'blackhole/issue-1': SHA }),
          ),
        ).toBe(0);
        expect(logs.join('\n')).toContain('mandatory');
      } finally {
        for (const s of spies) s.mockRestore();
      }
    });
  });
});
