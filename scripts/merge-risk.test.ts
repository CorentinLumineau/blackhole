import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from './lib/fs.ts';

const script = path.join(import.meta.dir, 'merge-risk.ts');

describe('merge-risk CLI', () => {
  test('exits 2 on missing input or conflicting flags', () => {
    expect(spawnSync('bun', ['run', script], { encoding: 'utf-8' }).status).toBe(2);
    expect(spawnSync('bun', ['run', script, '--files', 'a.json', '--name-status', 'b.txt'], { encoding: 'utf-8' }).status).toBe(2);
  });

  test('exits 0 for low-risk files and 1 for held workflow files', () => {
    const dir = makeTempDir('merge-risk-cli');
    try {
      const lowRisk = path.join(dir, 'low.json');
      fs.writeFileSync(lowRisk, JSON.stringify({ files: [{ path: 'src/utils.ts', status: 'M' }] }));
      const r0 = spawnSync('bun', ['run', script, '--files', lowRisk], { encoding: 'utf-8' });
      expect(r0.status).toBe(0);
      expect(JSON.parse(r0.stdout).automerge).toBe(true);

      const highRisk = path.join(dir, 'high.txt');
      fs.writeFileSync(highRisk, 'M\t.github/workflows/verify.yml\n');
      const r1 = spawnSync('bun', ['run', script, '--name-status', highRisk], { encoding: 'utf-8' });
      expect(r1.status).toBe(1);
      expect(JSON.parse(r1.stdout).automerge).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  test('reads the release block through the shared contract reader', () => {
    const dir = makeTempDir('merge-risk-cli-config');
    try {
      const files = path.join(dir, 'files.json');
      fs.writeFileSync(files, JSON.stringify({ files: [{ path: 'docs/x.md', status: 'M' }] }));
      const held = path.join(dir, 'held.json');
      fs.writeFileSync(held, JSON.stringify({ release: { version_bump: 'per-pr', hold_paths: ['docs/**'] } }));
      const r1 = spawnSync('bun', ['run', script, '--files', files, '--config', held], { encoding: 'utf-8' });
      expect(r1.status).toBe(1);
      expect(JSON.parse(r1.stdout).automerge).toBe(false);
      expect(spawnSync('bun', ['run', script, '--files', files], { encoding: 'utf-8' }).status).toBe(0);

      const malformed = path.join(dir, 'malformed.json');
      fs.writeFileSync(malformed, JSON.stringify({ release: { pr_trailers: 'x' } }));
      const r2 = spawnSync('bun', ['run', script, '--files', files, '--config', malformed], { encoding: 'utf-8' });
      expect(r2.status).toBe(2);
      expect(r2.stderr).toContain('release.pr_trailers');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
