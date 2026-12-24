import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from './lib/fs.ts';

const script = path.join(import.meta.dir, 'resource-gate.ts');

describe('resource-gate CLI', () => {
  test('exits 2 on missing --requested or invalid --nproc', () => {
    expect(spawnSync('bun', ['run', script], { encoding: 'utf-8' }).status).toBe(2);
    expect(spawnSync('bun', ['run', script, '--requested', '2', '--nproc', '0'], { encoding: 'utf-8' }).status).toBe(2);
  });

  test('evaluates synthetic /proc tree and caps batch_size with --slot-cap', () => {
    const dir = makeTempDir('resource-gate-cli');
    try {
      const procRoot = path.join(dir, 'proc');
      const slotsDir = path.join(dir, 'slots');
      fs.mkdirSync(procRoot, { recursive: true });
      fs.mkdirSync(slotsDir, { recursive: true });
      fs.writeFileSync(path.join(procRoot, 'loadavg'), '0.20 0.25 0.30 1/100 123\n');
      fs.writeFileSync(path.join(procRoot, 'meminfo'), 'MemTotal:       16384000 kB\nMemAvailable:   12000000 kB\n');

      const r = spawnSync(
        'bun',
        ['run', script, '--requested', '4', '--proc-root', procRoot, '--nproc', '8', '--slot-cap', '2', '--slots-dir', slotsDir],
        { encoding: 'utf-8' },
      );
      expect(r.status).toBe(0);
      const parsed = JSON.parse(r.stdout);
      expect(parsed.verdict).toBe('go');
      expect(parsed.batch_size).toBe(2);
      expect(parsed.host).toEqual({ mem_available_mb: 11719, load1: 0.2, cores: 8 });
      expect(parsed).not.toHaveProperty('swap_used_pct');

      fs.appendFileSync(path.join(procRoot, 'meminfo'), 'SwapTotal:       8000000 kB\nSwapFree:        2000000 kB\n');
      const swapped = spawnSync('bun', ['run', script, '--requested', '4', '--proc-root', procRoot, '--nproc', '8'], { encoding: 'utf-8' });
      expect(JSON.parse(swapped.stdout).swap_used_pct).toBe(75);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
