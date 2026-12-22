import { afterEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from './lib/fs.ts';

const scriptPath = path.resolve(import.meta.dirname, 'doc-lifecycle-sweep.ts');
const run = (args: string[]) =>
  Bun.spawn(['bun', 'run', scriptPath, ...args], {
    cwd: path.resolve(import.meta.dirname, '..'),
    stdout: 'pipe',
    stderr: 'pipe',
  });
const out = async (proc: ReturnType<typeof run>) =>
  Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()]);

const dirs: string[] = [];
const makeRepo = (): string => {
  const dir = makeTempDir('doc-lifecycle-sweep-cli');
  dirs.push(dir);
  return dir;
};

afterEach(() => {
  while (dirs.length > 0) {
    fs.rmSync(dirs.pop()!, { recursive: true, force: true });
  }
});

const write = (rootDir: string, relPath: string, content: string): void => {
  const abs = path.join(rootDir, relPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, 'utf-8');
};

describe('doc-lifecycle-sweep CLI', () => {
  test('prints one JSON line of sweepDocLifecycle report and exits 0 without modifying files', async () => {
    const repo = makeRepo();
    const planContent = '---\ntype: plan\nstatus: draft\nissue: 42\n---\n\n# Plan - Issue #42\n';
    write(repo, 'documentation/plans/p.md', planContent);
    write(repo, '.blackhole/queue.json', JSON.stringify({ issues: { '42': { status: 'merged' } } }));

    const [code, stdout, stderr] = await out(run(['--repo-root', repo]));
    expect(code).toBe(0);
    expect(stderr).toBe('');
    const trimmed = stdout.trim();
    expect(trimmed.includes('\n')).toBe(false);
    const parsed = JSON.parse(trimmed);
    expect(parsed.non_enum).toEqual([{ path: 'plans/p.md', status: 'draft' }]);
    expect(parsed.stale_current).toEqual([
      { path: 'plans/p.md', status: 'draft', issue: 42, source: 'frontmatter', queue_status: 'merged' },
    ]);
    expect(parsed.lifecycle_debt).toBe(1);
    expect(fs.readFileSync(path.join(repo, 'documentation/plans/p.md'), 'utf-8')).toBe(planContent);
  });

  test('supports optional --queue override', async () => {
    const repo = makeRepo();
    write(repo, 'documentation/plans/p.md', '---\ntype: plan\nstatus: archived\nissue: 7\n---\n\n# Plan\n');
    const customQueue = path.join(repo, 'custom.json');
    fs.writeFileSync(customQueue, JSON.stringify({ issues: { '7': { status: 'ready' } } }));

    const [code, stdout] = await out(run(['--repo-root', repo, '--queue', customQueue]));
    expect(code).toBe(0);
    const parsed = JSON.parse(stdout.trim());
    expect(parsed.archived_open).toEqual([
      { path: 'plans/p.md', issue: 7, source: 'frontmatter', queue_status: 'ready' },
    ]);
  });

  test('exits 2 with usage on unknown flag, missing --repo-root, bad --queue, or non-directory --repo-root', async () => {
    const repo = makeRepo();
    const filePath = path.join(repo, 'a-file.txt');
    fs.writeFileSync(filePath, 'x');
    const missingDir = path.join(repo, 'missing');

    for (const argv of [
      [],
      ['--repo-root'],
      ['--repo-root', repo, '--bogus'],
      ['--repo-root', repo, '--queue'],
      ['--repo-root', missingDir],
      ['--repo-root', filePath],
    ]) {
      const [code, , stderr] = await out(run(argv));
      expect(code).toBe(2);
      expect(stderr).toContain('Usage');
    }
  });

  test('a missing --repo-root is named above the usage text', async () => {
    const [, , stderr] = await out(run([]));
    expect(stderr).toContain('doc-lifecycle-sweep: missing required flag --repo-root');
  });

  test('--apply without a repo (flag or config) exits 1 and writes nothing', async () => {
    const repo = makeRepo();
    const planContent = '---\ntype: plan\nstatus: current\nissue: 42\n---\n\n# Plan - Issue #42\n';
    write(repo, 'documentation/plans/p.md', planContent);
    write(repo, '.blackhole/queue.json', JSON.stringify({ issues: { '42': { status: 'merged' } } }));

    const [code, stdout, stderr] = await out(run(['--repo-root', repo, '--apply']));
    expect(code).toBe(1);
    expect(stdout).toBe('');
    expect(stderr).toContain('--repo');
    expect(fs.readFileSync(path.join(repo, 'documentation/plans/p.md'), 'utf-8')).toBe(planContent);
  });

  test('--apply with a non-GitHub forge in config exits 1 and writes nothing', async () => {
    const repo = makeRepo();
    const planContent = '---\ntype: plan\nstatus: current\nissue: 42\n---\n\n# Plan - Issue #42\n';
    write(repo, 'documentation/plans/p.md', planContent);
    write(repo, '.blackhole/queue.json', JSON.stringify({ issues: { '42': { status: 'merged' } } }));
    write(repo, '.blackhole/config.json', JSON.stringify({ forge: 'gitea', repo: 'o/r' }));

    const [code, , stderr] = await out(run(['--repo-root', repo, '--apply']));
    expect(code).toBe(1);
    expect(stderr).toContain('gitea');
    expect(fs.readFileSync(path.join(repo, 'documentation/plans/p.md'), 'utf-8')).toBe(planContent);
  });

  test('--apply with an unknown extra flag, a valued --apply, or --repo alone exits 2', async () => {
    const repo = makeRepo();
    for (const argv of [
      ['--repo-root', repo, '--apply', '--bogus'],
      ['--repo-root', repo, '--apply', 'yes'],
      ['--repo-root', repo, '--repo', 'o/r'],
    ]) {
      const [code, , stderr] = await out(run(argv));
      expect(code).toBe(2);
      expect(stderr).toContain('Usage');
    }
  });
});
