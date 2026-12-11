import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from './lib/fs.ts';

const script = path.join(import.meta.dir, 'unharnessed-worker.ts');

describe('unharnessed-worker CLI', () => {
  test('exits 2 on missing role, missing prompt, or unknown flag', () => {
    expect(spawnSync('bun', ['run', script], { encoding: 'utf-8' }).status).toBe(2);
    expect(spawnSync('bun', ['run', script, '--role', 'implementer'], { encoding: 'utf-8' }).status).toBe(2);
    expect(spawnSync('bun', ['run', script, '--role', 'implementer', '--prompt', 'hi', '--bogus'], { encoding: 'utf-8' }).status).toBe(2);
  });

  test('--dry-run prints resolved command JSON and exits 0', () => {
    const dir = makeTempDir('unharnessed-dry');
    try {
      const r = spawnSync(
        'bun',
        ['run', script, '--role', 'implementer', '--prompt', 'Implement #11', '--cwd', dir, '--dry-run'],
        { encoding: 'utf-8' },
      );
      expect(r.status).toBe(0);
      const parsed = JSON.parse(r.stdout);
      expect(parsed).toMatchObject({ bin: expect.any(String), args: expect.any(Array) });
      expect(parsed.agentFile).toContain('implementer.md');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('executes custom UNHARNESSED_BIN and writes stdout to --out', () => {
    const dir = makeTempDir('unharnessed-exec');
    try {
      const fakeBin = path.join(dir, 'fake-unharnessed');
      fs.writeFileSync(fakeBin, '#!/bin/sh\necho "worker-done"\n', { mode: 0o755 });
      const outPath = path.join(dir, 'result.md');
      const r = spawnSync(
        'bun',
        ['run', script, '--role', 'implementer', '--prompt', 'Implement #11', '--cwd', dir, '--out', outPath],
        { encoding: 'utf-8', env: { ...process.env, UNHARNESSED_BIN: fakeBin } },
      );
      expect(r.status).toBe(0);
      expect(r.stdout.trim()).toBe('worker-done');
      expect(fs.readFileSync(outPath, 'utf-8').trim()).toBe('worker-done');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
