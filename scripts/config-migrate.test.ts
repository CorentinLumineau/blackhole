import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { withTempDir } from './lib/test-fixtures.ts';

const SCRIPT = path.join(import.meta.dir, 'config-migrate.ts');
const run = (args: string[]) => spawnSync('bun', ['run', SCRIPT, ...args], { encoding: 'utf-8' });
const BASE = { repo: 'owner/repo', target_branch: 'main', forge: 'github' };

describe('config-migrate CLI', () => {
  test('exits 1 on invalid JSON, writes nothing, and names the file', () => {
    withTempDir('config-migrate-cli-', (dir) => {
      fs.writeFileSync(path.join(dir, 'config.json'), '{ nope');
      const res = run(['--campaign-dir', dir]);
      expect(res.status).toBe(1);
      expect(res.stderr).toContain('config.json');
      expect(fs.readFileSync(path.join(dir, 'config.json'), 'utf-8')).toBe('{ nope');
      expect(fs.existsSync(path.join(dir, 'archive'))).toBe(false);
    });
  });

  test('exits 1 when config.json is missing', () => {
    withTempDir('config-migrate-cli-', (dir) => {
      const res = run(['--campaign-dir', dir]);
      expect(res.status).toBe(1);
      expect(res.stderr).toContain('config.json');
    });
  });

  test('exits 2 on a usage error', () => {
    expect(run([]).status).toBe(2);
    expect(run(['--campaign-dir', '/nonexistent', '--bogus']).status).toBe(2);
  });

  test('migrates a retired key from the real registry, prints one line, snapshots, then reports up to date', () => {
    withTempDir('config-migrate-cli-', (dir) => {
      const file = path.join(dir, 'config.json');
      fs.writeFileSync(file, JSON.stringify({ ...BASE, auto_sync: true, pareto_max_age_days: 3 }, null, 2));
      const first = run(['--campaign-dir', dir]);
      expect(first.status).toBe(0);
      const lines = first.stdout.trim().split('\n');
      expect(lines).toContain('config migrated: removed auto_sync');
      expect(lines).toContain('config migrated: removed pareto_max_age_days (was 3)');
      expect(JSON.parse(fs.readFileSync(file, 'utf-8'))).toEqual({ ...BASE, wave_scheduling: { pr_sizing: { mode: 'issue' } } });
      expect(fs.readdirSync(path.join(dir, 'archive')).some((f) => /^config-\d{8}-\d{6}\.json$/.test(f))).toBe(true);
      const bytes = fs.readFileSync(file, 'utf-8');
      const second = run(['--campaign-dir', dir]);
      expect(second.status).toBe(0);
      expect(second.stdout.trim()).toBe('config: up to date');
      expect(fs.readFileSync(file, 'utf-8')).toBe(bytes);
    });
  });

  test('--dry-run prints the lines and leaves the file untouched', () => {
    withTempDir('config-migrate-cli-', (dir) => {
      const file = path.join(dir, 'config.json');
      const original = JSON.stringify({ ...BASE, auto_sync: true });
      fs.writeFileSync(file, original);
      const res = run(['--campaign-dir', dir, '--dry-run']);
      expect(res.status).toBe(0);
      expect(res.stdout).toContain('config migrated: removed auto_sync');
      expect(fs.readFileSync(file, 'utf-8')).toBe(original);
    });
  });
});
