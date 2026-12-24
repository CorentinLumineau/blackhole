import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { cleanGitEnv, runGit, withTempDir } from './lib/test-fixtures.ts';

const ROOT = path.resolve(import.meta.dir, '..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf-8');

const SWEEP = 'src/references/orchestrator-dispatch.md';

describe('playbooks honour target_branch (#2868)', () => {
  test('no shipped playbook command or prose names origin/main outside the protected-branch sweep', () => {
    const hits = fs
      .readdirSync(path.join(ROOT, 'src'), { recursive: true, encoding: 'utf-8' })
      .filter((name) => name.endsWith('.md'))
      .flatMap((name) =>
        read(path.join('src', name))
          .split('\n')
          .filter((line) => /origin[/ ]main\b/.test(line) && !line.includes('"origin/master"'))
          .map((line) => `${name}: ${line.trim()}`),
      );
    expect(hits).toEqual([]);
  });

  test('the branch tracking sweep also reports a worker branch of any lane tracking the target branch', () => {
    const block = read(SWEEP).match(/```bash\n(git for-each-ref[\s\S]*?)```/)?.[1];
    expect(block).toBeDefined();
    withTempDir('tracking-sweep-', (dir) => {
      runGit(dir, ['init', '--quiet', '-b', 'develop']);
      runGit(dir, ['-c', 'user.email=t@example.com', '-c', 'user.name=T', 'commit', '--quiet', '--allow-empty', '-m', 'i']);
      runGit(dir, ['remote', 'add', 'origin', dir]);
      runGit(dir, ['fetch', '--quiet', 'origin']);
      for (const branch of ['blackhole/issue-1', 'claude/issue-2', 'cursor/issue-4-slug', 'feature/other']) {
        runGit(dir, ['branch', '--quiet', '--track', branch, 'origin/develop']);
      }
      runGit(dir, ['branch', '--quiet', '--no-track', 'claude/issue-3', 'origin/develop']);

      const out = spawnSync('bash', ['-c', block!.replaceAll('<target_branch>', 'develop')], { cwd: dir, encoding: 'utf-8', env: cleanGitEnv() });
      expect(out.stdout.trim().split('\n')).toEqual(['blackhole/issue-1', 'claude/issue-2', 'cursor/issue-4-slug']);
    });
  });
});

describe('playbooks do not assume .blackhole/ is gitignored (#2868)', () => {
  const REFRESH = ['src/references/phase-loop.md', 'src/references/orchestrator-runtime.md'];

  test.each(REFRESH)('%s refreshes the main clone through the state-preserving command', (rel) => {
    expect(read(rel)).toContain('bun run scripts/repo-state-guard.ts fast-forward');
    expect(read(rel)).not.toContain('merge --ff-only origin');
    expect(read(rel)).not.toContain('is fully `.gitignore`-excluded');
  });

  test('the orchestrator dirty count ignores tracked campaign state', () => {
    const command = read('src/agents/orchestrator.md').match(/`(git status --porcelain[^`]*)`/)?.[1];
    expect(command).toBeDefined();
    withTempDir('dirty-count-', (dir) => {
      runGit(dir, ['init', '--quiet', '-b', 'main']);
      fs.mkdirSync(path.join(dir, '.blackhole'));
      fs.writeFileSync(path.join(dir, '.blackhole/queue.json'), '{}\n');
      runGit(dir, ['add', '-A']);
      runGit(dir, ['-c', 'user.email=t@example.com', '-c', 'user.name=T', 'commit', '--quiet', '-m', 'i']);
      fs.writeFileSync(path.join(dir, '.blackhole/queue.json'), '{"v":2}\n');
      const count = () => spawnSync('bash', ['-c', command!], { cwd: dir, encoding: 'utf-8' }).stdout;

      expect(count()).toBe('');
      fs.writeFileSync(path.join(dir, 'stray.txt'), 'x\n');
      expect(count()).toContain('stray.txt');
    });
  });
});
