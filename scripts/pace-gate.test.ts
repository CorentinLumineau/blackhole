import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from './lib/fs.ts';

const script = path.join(import.meta.dir, 'pace-gate.ts');

describe('pace-gate CLI', () => {
  test('exits 2 on missing --current/--max or unknown --host', () => {
    expect(spawnSync('bun', ['run', script], { encoding: 'utf-8' }).status).toBe(2);
    expect(spawnSync('bun', ['run', script, '--current', '1', '--max', '2', '--host', 'bogus'], { encoding: 'utf-8' }).status).toBe(2);
  });

  test('prints unavailable verdict JSON for generic host and exits 0', () => {
    const dir = makeTempDir('pace-gate-cli');
    try {
      const cfg = path.join(dir, 'config.json');
      fs.writeFileSync(cfg, JSON.stringify({ repo: 'acme/widgets' }));
      const r = spawnSync(
        'bun',
        ['run', script, '--current', '1', '--max', '2', '--host', 'generic', '--config', cfg, '--now', '1700000000'],
        { encoding: 'utf-8' },
      );
      expect(r.status).toBe(0);
      const parsed = JSON.parse(r.stdout);
      expect(parsed.verdict).toBe('unavailable');
      expect(parsed.concurrency).toBe(1);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('evaluates fresh Claude rate-limit cache with --catchup and exits 0', () => {
    const dir = makeTempDir('pace-gate-cache');
    try {
      const cfg = path.join(dir, 'config.json');
      const cache = path.join(dir, 'rate-limits.json');
      const now = Math.floor(Date.now() / 1000);
      fs.writeFileSync(cfg, JSON.stringify({ repo: 'acme/widgets' }));
      fs.writeFileSync(
        cache,
        JSON.stringify({
          source: 'rate_limit_event',
          rate_limits: {
            five_hour: { used_percentage: 20, resets_at: now + 7200 },
            seven_day: { used_percentage: 30, resets_at: now + 86400 * 4 },
          },
        }),
      );
      const r = spawnSync(
        'bun',
        ['run', script, '--current', '1', '--max', '4', '--host', 'claude', '--config', cfg, '--cache', cache, '--now', String(now), '--catchup'],
        { encoding: 'utf-8' },
      );
      expect(r.status).toBe(0);
      const parsed = JSON.parse(r.stdout);
      expect(parsed.verdict).not.toBe('unavailable');
      expect(parsed.reasons).toContain('compartments skipped: catchup paces to its lines');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
