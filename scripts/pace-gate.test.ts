import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from './lib/fs.ts';

const script = path.join(import.meta.dir, 'pace-gate.ts');

describe('pace-gate CLI', () => {
  test('needs no worker counts and exits 2 on an unknown --host (#2960)', () => {
    expect(spawnSync('bun', ['run', script, '--host', 'generic', '--config', '/nonexistent/config.json'], { encoding: 'utf-8' }).status).toBe(0);
    expect(spawnSync('bun', ['run', script, '--host', 'bogus'], { encoding: 'utf-8' }).status).toBe(2);
  });

  test('prints unavailable verdict JSON for generic host and exits 0', () => {
    const dir = makeTempDir('pace-gate-cli');
    try {
      const cfg = path.join(dir, 'config.json');
      fs.writeFileSync(cfg, JSON.stringify({ repo: 'acme/widgets' }));
      const r = spawnSync(
        'bun',
        ['run', script, '--host', 'generic', '--config', cfg, '--now', '1700000000'],
        { encoding: 'utf-8' },
      );
      expect(r.status).toBe(0);
      const parsed = JSON.parse(r.stdout);
      expect(parsed.verdict).toBe('unavailable');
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
        ['run', script, '--host', 'claude', '--config', cfg, '--cache', cache, '--now', String(now), '--catchup'],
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

  describe('a usage history anchored on another account', () => {
    // The cache's age is read from its mtime, so the clock is real.
    const now = Math.floor(Date.now() / 1000);
    const setup = (dir: string): { cfg: string; cache: string } => {
      const cfg = path.join(dir, 'config.json');
      const cache = path.join(dir, 'rate-limits.json');
      fs.writeFileSync(cfg, JSON.stringify({ repo: 'acme/widgets' }));
      // The history beside the config was last written by an account whose week resets 19 h later.
      fs.writeFileSync(
        path.join(dir, 'usage-history.jsonl'),
        `${JSON.stringify({ observed_at: now - 600, used_percentage: 40, resets_at: now + 109 * 3600 })}\n`,
      );
      fs.writeFileSync(
        cache,
        JSON.stringify({
          source: 'rate_limit_event',
          rate_limits: {
            five_hour: { used_percentage: 10, resets_at: now + 3600 },
            seven_day: { used_percentage: 30, resets_at: now + 90 * 3600 },
          },
        }),
      );
      return { cfg, cache };
    };
    const gate = (cfg: string, cache: string, extra: string[] = []) =>
      spawnSync(
        'bun',
        ['run', script, '--host', 'claude', '--config', cfg, '--cache', cache, '--now', String(now), '--catchup', ...extra],
        { encoding: 'utf-8' },
      );

    test('refuses the cache and names the flag pace-gate takes', () => {
      const dir = makeTempDir('pace-gate-foreign');
      try {
        const { cfg, cache } = setup(dir);
        const r = gate(cfg, cache);
        expect(r.status).toBe(0);
        const parsed = JSON.parse(r.stdout);
        expect(parsed.verdict).toBe('unavailable');
        expect(parsed.reasons[0]).toContain('another account');
        expect(parsed.reasons[0]).toContain('--usage-file');
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    test('--usage-file with the lane own reading is evaluated despite the foreign anchor', () => {
      const dir = makeTempDir('pace-gate-foreign');
      try {
        const { cfg, cache } = setup(dir);
        const usage = path.join(dir, 'usage.json');
        fs.writeFileSync(
          usage,
          JSON.stringify({
            plan: 'max',
            read_at: now - 5,
            windows: [
              { name: 'five_hour', used_pct: 10, resets_at: now + 3600 },
              { name: 'seven_day', used_pct: 30, resets_at: now + 90 * 3600 },
            ],
          }),
        );
        const r = gate(cfg, cache, ['--usage-file', usage]);
        expect(r.status).toBe(0);
        const parsed = JSON.parse(r.stdout);
        expect(parsed.verdict).not.toBe('unavailable');
        expect(parsed.reasons.join(' ')).not.toContain('another account');
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  describe('invalid CLI flags exit 2 (#3489)', () => {
    const run = (args: string[]) => spawnSync('bun', ['run', script, ...args], { encoding: 'utf-8' });

    test.each<[string, string[], string]>([
      ['unknown --usage flag', ['--host', 'generic', '--usage', '/nonexistent/u.json'], 'unknown flag(s): --usage'],
      ['typoed --catch-up flag', ['--host', 'generic', '--catch-up'], 'unknown flag(s): --catch-up'],
      ['empty --now string (must not coerce to epoch 0)', ['--host', 'generic', '--now', ''], '--now must be a non-negative integer'],
      ['whitespace --now string', ['--host', 'generic', '--now', '   '], '--now must be a non-negative integer'],
      ['negative --now', ['--host', 'generic', '--now', '-1'], '--now must be a non-negative integer'],
      ['fractional --now', ['--host', 'generic', '--now', '1.5'], '--now must be a non-negative integer'],
      ['scientific-notation --now', ['--host', 'generic', '--now', '1e5'], '--now must be a non-negative integer'],
      ['unsafe integer --now', ['--host', 'generic', '--now', '9007199254740992'], '--now must be a non-negative integer'],
      ['bare --now at end', ['--host', 'generic', '--now'], '--now must be a non-negative integer'],
      ['bare --now before another flag', ['--host', 'generic', '--now', '--catchup'], '--now must be a non-negative integer'],
      ['bare --config', ['--host', 'generic', '--config'], '--config needs a value'],
      ['bare --config before another flag', ['--host', 'generic', '--config', '--catchup'], '--config needs a value'],
      ['empty --config', ['--host', 'generic', '--config', ''], '--config needs a value'],
      ['whitespace --config', ['--host', 'generic', '--config', '   '], '--config needs a value'],
      ['bare --cache', ['--host', 'generic', '--cache'], '--cache needs a value'],
      ['empty --cache', ['--host', 'generic', '--cache', ''], '--cache needs a value'],
      ['bare --usage-file', ['--host', 'generic', '--usage-file'], '--usage-file needs a value'],
      ['empty --usage-file', ['--host', 'generic', '--usage-file', ''], '--usage-file needs a value'],
      ['bare --host', ['--host'], '--host needs a value'],
      ['empty --host', ['--host', ''], '--host needs a value'],
      ['whitespace --host', ['--host', '   '], '--host needs a value'],
      ['non-boolean --catchup foo', ['--host', 'generic', '--catchup', 'foo'], '--catchup takes no value'],
      ['non-boolean --catchup true', ['--host', 'generic', '--catchup', 'true'], '--catchup takes no value'],
      ['non-boolean --catchup empty string', ['--host', 'generic', '--catchup', ''], '--catchup takes no value'],
    ])('rejects %s', (_label, args, expectedErr) => {
      const r = run(args);
      expect(r.status).toBe(2);
      expect(r.stdout).toBe('');
      expect(r.stderr).toContain(expectedErr);
    });
  });
});
