import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from './lib/fs.ts';

const script = path.join(import.meta.dir, 'review-noise-report.ts');

describe('review-noise-report CLI', () => {
  test('exits 2 on missing ledger or invalid --since window', () => {
    const missing = spawnSync('bun', ['run', script, '--ledger', '/no/such/ledger.json'], { encoding: 'utf-8' });
    expect(missing.status).toBe(2);
    expect(missing.stderr).toContain('ledger not found');

    const dir = makeTempDir('noise-bad-since');
    try {
      const ledger = path.join(dir, 'ledger.json');
      fs.writeFileSync(ledger, JSON.stringify({ findings: [] }));
      const badSince = spawnSync('bun', ['run', script, '--ledger', ledger, '--since', 'bogus'], { encoding: 'utf-8' });
      expect(badSince.status).toBe(2);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('prints JSON and markdown reports for a valid ledger', () => {
    const dir = makeTempDir('noise-ok');
    try {
      const ledger = path.join(dir, 'ledger.json');
      fs.writeFileSync(
        ledger,
        JSON.stringify({
          findings: [
            { vcode: 'V-TEST-01', severity: 'BLOCK', status: 'resolved', created_at: new Date().toISOString() },
          ],
        }),
      );
      const jsonOut = spawnSync('bun', ['run', script, '--ledger', ledger, '--since', '7d', '--json'], { encoding: 'utf-8' });
      expect(jsonOut.status).toBe(0);
      const parsed = JSON.parse(jsonOut.stdout);
      expect(parsed.vcodes).toHaveLength(1);
      expect(parsed.vcodes[0].vcode).toBe('V-TEST-01');

      const mdOut = spawnSync('bun', ['run', script, '--ledger', ledger, '--since', '7d'], { encoding: 'utf-8' });
      expect(mdOut.status).toBe(0);
      expect(mdOut.stdout).toContain('V-TEST-01');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('--now pins the window end, and a malformed --now is a usage error', () => {
    const dir = makeTempDir('noise-now');
    try {
      const ledger = path.join(dir, 'ledger.json');
      fs.writeFileSync(
        ledger,
        JSON.stringify({
          findings: [
            { vcode: 'V-TEST-01', status: 'resolved', created_at: '2026-01-04T12:00:00.000Z' },
            { vcode: 'V-DRY-01', status: 'resolved', created_at: '2025-12-01T12:00:00.000Z' },
          ],
        }),
      );
      const run = (...extra: string[]) => spawnSync('bun', ['run', script, '--ledger', ledger, '--since', '7d', '--json', ...extra], { encoding: 'utf-8' });
      const pinned = run('--now', '2026-01-05T00:00:00.000Z');
      expect(pinned.status).toBe(0);
      expect(JSON.parse(pinned.stdout).vcodes.map((v: { vcode: string }) => v.vcode)).toEqual(['V-TEST-01']);

      for (const bad of [['--now', 'yesterday'], ['--now']]) {
        const refused = run(...bad);
        expect(refused.status).toBe(2);
        expect(refused.stderr).toContain('--now');
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
