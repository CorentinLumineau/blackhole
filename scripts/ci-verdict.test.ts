import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from './lib/fs.ts';

const script = path.join(import.meta.dir, 'ci-verdict.ts');

const withFiles = (fn: (dir: string) => void) => {
  const dir = makeTempDir('ci-verdict-cli');
  try {
    fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};

describe('ci-verdict CLI', () => {
  test('exits 2 on missing --checks or malformed --required', () => {
    expect(spawnSync('bun', ['run', script], { encoding: 'utf-8' }).status).toBe(2);
    expect(spawnSync('bun', ['run', script, '--checks', 'x.json', '--required'], { encoding: 'utf-8' }).status).toBe(2);
  });

  test('exits 0 on green, 1 on red, and 3 on pending snapshots', () => {
    withFiles((dir) => {
      const greenFile = path.join(dir, 'green.json');
      fs.writeFileSync(greenFile, JSON.stringify({ total_count: 1, check_runs: [{ name: 'test', status: 'completed', conclusion: 'success' }] }));
      const green = spawnSync('bun', ['run', script, '--checks', greenFile, '--required', 'test'], { encoding: 'utf-8' });
      expect(green.status).toBe(0);
      expect(JSON.parse(green.stdout).verdict).toBe('green');

      const redFile = path.join(dir, 'red.json');
      fs.writeFileSync(redFile, JSON.stringify({ total_count: 1, check_runs: [{ name: 'test', status: 'completed', conclusion: 'failure' }] }));
      const red = spawnSync('bun', ['run', script, '--checks', redFile, '--required', 'test'], { encoding: 'utf-8' });
      expect(red.status).toBe(1);
      expect(JSON.parse(red.stdout).verdict).toBe('red');

      const pendingFile = path.join(dir, 'pending.json');
      fs.writeFileSync(pendingFile, JSON.stringify({ total_count: 1, check_runs: [{ name: 'test', status: 'in_progress', conclusion: null }] }));
      const pending = spawnSync('bun', ['run', script, '--checks', pendingFile, '--required', 'test'], { encoding: 'utf-8' });
      expect(pending.status).toBe(3);
      expect(JSON.parse(pending.stdout).verdict).toBe('pending');
    });
  });
});
