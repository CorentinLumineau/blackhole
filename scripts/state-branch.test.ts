import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from './lib/fs.ts';

const script = path.join(import.meta.dir, 'state-branch.ts');

const git = (cwd: string, args: string[]) => {
  const r = spawnSync('git', args, {
    cwd,
    encoding: 'utf-8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'test',
      GIT_AUTHOR_EMAIL: 'test@local',
      GIT_COMMITTER_NAME: 'test',
      GIT_COMMITTER_EMAIL: 'test@local',
    },
  });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout.trim();
};

const withRepoWithRemote = (fn: (repo: string) => void) => {
  const dir = makeTempDir('state-branch-cli');
  const bare = path.join(dir, 'origin.git');
  const repo = path.join(dir, 'work');
  try {
    fs.mkdirSync(bare, { recursive: true });
    fs.mkdirSync(repo, { recursive: true });
    git(bare, ['init', '--bare', '--quiet']);
    git(repo, ['init', '--quiet', '-b', 'main']);
    git(repo, ['remote', 'add', 'origin', bare]);
    fs.writeFileSync(path.join(repo, 'README.md'), 'init\n');
    git(repo, ['add', 'README.md']);
    git(repo, ['commit', '--quiet', '-m', 'init']);
    git(repo, ['push', '--quiet', '-u', 'origin', 'main']);
    fn(repo);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};

const run = (cwd: string, args: string[]) =>
  spawnSync('bun', ['run', script, ...args], {
    cwd,
    encoding: 'utf-8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'test',
      GIT_AUTHOR_EMAIL: 'test@local',
      GIT_COMMITTER_NAME: 'test',
      GIT_COMMITTER_EMAIL: 'test@local',
    },
  });

describe('state-branch CLI', () => {
  test('exits 2 on missing or unknown subcommand or flag', () => {
    withRepoWithRemote((repo) => {
      const badCmd = run(repo, ['bogus']);
      expect(badCmd.status).toBe(2);
      expect(badCmd.stderr).toContain('Usage:');

      const badFlag = run(repo, ['push', '--unknown']);
      expect(badFlag.status).toBe(2);
      expect(badFlag.stderr).toContain('Usage:');
    });
  });

  test('push reports empty, pushed, and unchanged states', () => {
    withRepoWithRemote((repo) => {
      const empty = run(repo, ['push']);
      expect(empty.status).toBe(0);
      expect(empty.stdout).toContain('nothing under .blackhole/ to push');

      fs.mkdirSync(path.join(repo, '.blackhole'), { recursive: true });
      fs.writeFileSync(path.join(repo, '.blackhole', 'queue.json'), '{"issues":{}}\n');
      const pushed = run(repo, ['push', '--message', 'checkpoint']);
      expect(pushed.status).toBe(0);
      expect(pushed.stdout).toContain('pushed 1 files');

      const unchanged = run(repo, ['push']);
      expect(unchanged.status).toBe(0);
      expect(unchanged.stdout).toContain('already holds these 1 files');
    });
  });

  test('pull reports absent, conflict (exit 1), and --force restore (exit 0)', () => {
    withRepoWithRemote((repo) => {
      const absent = run(repo, ['pull']);
      expect(absent.status).toBe(0);
      expect(absent.stdout).toContain('no blackhole/state branch on origin');

      fs.mkdirSync(path.join(repo, '.blackhole'), { recursive: true });
      const queuePath = path.join(repo, '.blackhole', 'queue.json');
      fs.writeFileSync(queuePath, '{"issues":{"1":{"status":"ready"}}}\n');
      expect(run(repo, ['push']).status).toBe(0);

      fs.writeFileSync(queuePath, '{"issues":{"1":{"status":"merged"}}}\n');
      const conflict = run(repo, ['pull']);
      expect(conflict.status).toBe(1);
      expect(conflict.stderr).toContain('queue.json');
      expect(conflict.stderr).toContain('--force');

      const forced = run(repo, ['pull', '--force']);
      expect(forced.status).toBe(0);
      expect(forced.stdout).toContain('restored 1 files');
      expect(fs.readFileSync(queuePath, 'utf-8')).toContain('"ready"');
    });
  });
});
