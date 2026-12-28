import { afterEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { cleanupDirEntries, makeTempDir } from './lib/fs.ts';

const script = path.join(import.meta.dir, 'roadmap.ts');
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) {
    cleanupDirEntries(d);
    fs.rmdirSync(d);
  }
});

function repo(config: object | null): string {
  const root = makeTempDir('roadmap-cli');
  dirs.push(root);
  fs.mkdirSync(path.join(root, '.blackhole'));
  fs.writeFileSync(path.join(root, '.blackhole/queue.json'), JSON.stringify({ issues: { '1': { title: 'Only', status: 'ready', pareto: { gain: 5, effort: 5, priority: 30 } } } }));
  if (config) fs.writeFileSync(path.join(root, '.blackhole/config.json'), JSON.stringify(config));
  return root;
}
const run = (root: string, ...args: string[]) => Bun.spawnSync(['bun', 'run', script, '--repo-root', root, '--date', '2026-11-26', ...args]);

describe('roadmap.ts', () => {
  test('writes the configured file, then reports it unchanged', () => {
    const root = repo({ roadmap: { enabled: true, path: 'documentation/plans/roadmap.md' } });
    expect(JSON.parse(run(root).stdout.toString())).toEqual({ status: 'written', path: 'documentation/plans/roadmap.md', index: 'none' });
    expect(fs.readFileSync(path.join(root, 'documentation/plans/roadmap.md'), 'utf-8')).toContain('| 1 | #1 Only |');
    expect(JSON.parse(run(root).stdout.toString()).status).toBe('unchanged');
  });

  test.each([
    ['an open PR', { title: 'Only', status: 'ready', pr: 10 }],
    ['a new issue', { title: 'Only', status: 'ready' }],
  ])('%s an answered owner decision holds renders as held, not as work', (_, issue) => {
    const root = repo({ roadmap: { enabled: true, path: 'documentation/plans/roadmap.md' } });
    const queue = JSON.stringify({ issues: { '1': issue } });
    fs.writeFileSync(path.join(root, '.blackhole/queue.json'), queue);
    fs.writeFileSync(
      path.join(root, '.blackhole/owner-decisions.json'),
      JSON.stringify({ decisions: [{ id: 'PD-1', date: '2026-12-22', text: 'hold', answer: 'hold', refs: ['pr' in issue ? 10 : 1] }] }),
    );
    run(root);
    expect(fs.readFileSync(path.join(root, 'documentation/plans/roadmap.md'), 'utf-8')).toContain('held: owner');
    expect(fs.readFileSync(path.join(root, '.blackhole/queue.json'), 'utf-8')).toBe(queue);
  });

  test('a config without roadmap.path is a no-op that creates nothing', () => {
    const root = repo({ docs_governance: { enabled: true } });
    expect(JSON.parse(run(root).stdout.toString())).toEqual({ status: 'skipped', reason: 'no-path' });
    expect(fs.existsSync(path.join(root, 'documentation'))).toBe(false);
  });

  test('a path outside the repo exits 1 and writes nothing', () => {
    const root = repo({ roadmap: { enabled: true, path: '../escape.md' } });
    const result = run(root);
    expect(result.exitCode).toBe(1);
    expect(result.stderr.toString()).toContain('roadmap.path');
  });

  test('no config and no queue is a clean no-op, not an error', () => {
    const root = makeTempDir('roadmap-cli-empty');
    dirs.push(root);
    const result = run(root);
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout.toString())).toEqual({ status: 'skipped', reason: 'no-path' });
  });

  test('a configured path with no queue still exits 1', () => {
    const root = makeTempDir('roadmap-cli-noqueue');
    dirs.push(root);
    fs.mkdirSync(path.join(root, '.blackhole'));
    fs.writeFileSync(path.join(root, '.blackhole/config.json'), JSON.stringify({ roadmap: { enabled: true, path: 'documentation/plans/roadmap.md' } }));
    const result = run(root);
    expect(result.exitCode).toBe(1);
    expect(result.stderr.toString()).toContain('no queue');
  });

  test('a configured path that holds a foreign document exits 1 and leaves it intact', () => {
    const root = repo({ roadmap: { enabled: true, path: 'README.md' } });
    fs.writeFileSync(path.join(root, 'README.md'), '---\ntitle: mine\n---\n\n# Readme\n');
    const result = run(root);
    expect(result.exitCode).toBe(1);
    expect(result.stderr.toString()).toContain('README.md');
    expect(fs.readFileSync(path.join(root, 'README.md'), 'utf-8')).toBe('---\ntitle: mine\n---\n\n# Readme\n');
  });

  test('an unknown flag exits 2', () => {
    expect(run(repo(null), '--nope').exitCode).toBe(2);
  });

  test.each([
    ['a value on the security switch', ['--include-security-text', 'false'], '--include-security-text takes no value'],
    ['--date without a value', ['--date'], '--date needs a value'],
    ['an empty --date', ['--date', ''], '--date needs a value'],
    ['an empty --repo-root', ['--repo-root', ''], '--repo-root needs a value'],
    ['a blank --campaign-dir', ['--campaign-dir', ' '], '--campaign-dir needs a value'],
    ['--campaign-dir without a value', ['--campaign-dir'], '--campaign-dir needs a value'],
  ])('%s exits 2 and writes nothing', (_, args, message) => {
    const root = repo({ roadmap: { enabled: true, path: 'documentation/plans/roadmap.md' } });
    const result = run(root, ...args);
    expect(result.exitCode).toBe(2);
    expect(result.stderr.toString()).toContain(message);
    expect(fs.existsSync(path.join(root, 'documentation'))).toBe(false);
  });

  test('omits security Why and Waiting for by default and includes them with --include-security-text', () => {
    const root = repo({ roadmap: { enabled: true, path: 'documentation/plans/roadmap.md' } });
    fs.writeFileSync(path.join(root, '.blackhole/queue.json'), JSON.stringify({
      issues: {
        '1': { title: 'Harden auth', status: 'ready', route: { security_review_required: true }, pareto: { gain: 8, effort: 3, priority: 64, rationale: 'secret-why-text' } },
        '2': { title: 'Fix X (V-SEC-05)', status: 'blocked', notes: 'owner: secret-wait-text', pareto: { gain: 7, effort: 3, priority: 56 } },
      },
    }));
    const outPath = path.join(root, 'documentation/plans/roadmap.md');

    expect(run(root).exitCode).toBe(0);
    const hidden = fs.readFileSync(outPath, 'utf-8');
    expect(hidden).not.toContain('secret-why-text');
    expect(hidden).not.toContain('secret-wait-text');

    expect(run(root, '--include-security-text').exitCode).toBe(0);
    const shown = fs.readFileSync(outPath, 'utf-8');
    expect(shown).toContain('secret-why-text');
    expect(shown).toContain('secret-wait-text');
  });
});
