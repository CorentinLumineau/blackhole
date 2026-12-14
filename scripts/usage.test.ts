import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { root } from './lib/build/paths.ts';
import { withTempDir } from './lib/test-fixtures.ts';

const cli = path.join(root, 'scripts', 'usage.ts');
const NOW = 1_800_000_000;
const HOUR = 3600;
const windows = [
  { name: 'five_hour', used_pct: 40, resets_at: NOW + 2 * HOUR },
  { name: 'seven_day', used_pct: 30, resets_at: NOW + 90 * HOUR },
];

const run = (dir: string, args: string[], extraEnv: Record<string, string> = {}) => {
  const r = spawnSync('bun', ['run', cli, '--config', path.join(dir, 'config.json'), '--now', String(NOW), ...args], {
    encoding: 'utf-8',
    env: { PATH: process.env.PATH ?? '', ...extraEnv },
  });
  return { code: r.status, stdout: r.stdout, out: r.stdout.trim() ? JSON.parse(r.stdout) : null, err: r.stderr };
};

describe('usage CLI', () => {
  test('--usage file: one JSON line with plan, windows, source and read_at', () => {
    withTempDir('usage-cli', (dir) => {
      const file = path.join(dir, 'usage.json');
      fs.writeFileSync(file, JSON.stringify({ plan: 'max', read_at: NOW - 5, windows }));
      const r = run(dir, ['--usage', file]);
      expect(r.code).toBe(0);
      expect(r.stdout.trim().split('\n')).toHaveLength(1);
      expect(r.out).toMatchObject({ plan: 'max', windows, source: 'usage-file', provider: 'usage-file', read_at: NOW - 5, extra_usage: null, reason: null });
    });
  });

  test('--cache: the statusline cache is provider statusline', () => {
    withTempDir('usage-cli', (dir) => {
      const cache = path.join(dir, 'rate-limits.json');
      fs.writeFileSync(cache, JSON.stringify({ rate_limits: { seven_day: { used_percentage: 30, resets_at: NOW + 90 * HOUR } } }));
      fs.utimesSync(cache, NOW - 10, NOW - 10);
      expect(run(dir, ['--cache', cache, '--host', 'claude']).out).toMatchObject({ provider: 'statusline', source: 'rate-limit-cache' });
    });
  });

  test('no file and no cache: exit 0, source none, a reason on stdout and on stderr', () => {
    withTempDir('usage-cli', (dir) => {
      const r = run(dir, ['--cache', path.join(dir, 'missing.json'), '--host', 'claude']);
      expect(r.code).toBe(0);
      expect(r.out).toMatchObject({ source: 'none', provider: 'none', windows: [] });
      expect(r.out.reason).toBeTruthy();
      expect(r.err.startsWith('usage: ')).toBe(true);
    });
  });

  test('--host cursor without a file reports none with the cursor reason', () => {
    withTempDir('usage-cli', (dir) => {
      const r = run(dir, ['--host', 'cursor']);
      expect(r.code).toBe(0);
      expect(r.out.source).toBe('none');
      expect(r.out.reason).toContain('cursor');
    });
  });

  test('a malformed or missing --usage file, a bad --now or --host, an unknown flag: exit 2', () => {
    withTempDir('usage-cli', (dir) => {
      const bad = path.join(dir, 'bad.json');
      fs.writeFileSync(bad, '{nope');
      expect(run(dir, ['--usage', bad]).code).toBe(2);
      expect(run(dir, ['--usage', path.join(dir, 'missing.json')]).code).toBe(2);
      expect(run(dir, ['--now', 'abc']).code).toBe(2);
      expect(run(dir, ['--host', 'x']).code).toBe(2);
      expect(run(dir, ['--group']).code).toBe(2);
      expect(run(dir, ['--bogus', '1']).code).toBe(2);
    });
  });

  test('--host antigravity scopes to --group or AGY_USAGE_GROUP and exposes groups', () => {
    withTempDir('usage-cli-agy-group', (dir) => {
      const payload = {
        status: 'SUCCESS',
        command: {
          name: 'usage',
          data: {
            groups: [
              {
                name: 'Gemini Models',
                buckets: [
                  { id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.926508367061615, reset_time: NOW + 90 * HOUR },
                  { id: 'gemini-5h', window: '5h', remaining_fraction: 0.957330048084259, reset_time: NOW + 2 * HOUR },
                ],
              },
              {
                name: 'Claude and GPT models',
                buckets: [
                  { id: '3p-weekly', window: 'weekly', remaining_fraction: 0, reset_time: NOW + 90 * HOUR },
                ],
              },
            ],
          },
        },
      };
      const fakeAgy = path.join(dir, 'fake-agy.sh');
      fs.writeFileSync(fakeAgy, `#!/bin/sh\ncat <<'EOF'\n${JSON.stringify(payload)}\nEOF\n`, { mode: 0o755 });

      const viaFlag = run(dir, ['--host', 'antigravity', '--group', 'gemini'], { AGY_BIN: fakeAgy });
      expect(viaFlag.code).toBe(0);
      expect(viaFlag.out.source).toBe('antigravity-cli');
      expect(viaFlag.out.windows).toEqual([
        { name: 'five_hour', used_pct: 4.27, resets_at: NOW + 2 * HOUR },
        { name: 'seven_day', used_pct: 7.35, resets_at: NOW + 90 * HOUR },
      ]);
      expect(Object.keys(viaFlag.out.groups)).toEqual(['Gemini Models', 'Claude and GPT models']);

      const viaEnv = run(dir, ['--host', 'antigravity'], { AGY_BIN: fakeAgy, AGY_USAGE_GROUP: 'Gemini Models' });
      expect(viaEnv.code).toBe(0);
      expect(viaEnv.out.windows).toEqual([
        { name: 'five_hour', used_pct: 4.27, resets_at: NOW + 2 * HOUR },
        { name: 'seven_day', used_pct: 7.35, resets_at: NOW + 90 * HOUR },
      ]);

      const unknown = run(dir, ['--host', 'antigravity', '--group', 'nonexistent'], { AGY_BIN: fakeAgy });
      expect(unknown.code).toBe(0);
      expect(unknown.out.source).toBe('none');
      expect(unknown.out.windows).toEqual([]);
      expect(unknown.out.reason).toContain('nonexistent');
    });
  });
});

describe('usage CLI, desktop get_usage payload', () => {
  const desktop = (rows: unknown[]) => ({ plan: { status: 'ok', plan: 'Max', windows: rows, extraUsage: { enabled: false } } });
  const rows = [
    { label: '5-hour limit', percentUsed: 19, resetsAt: NOW + 2 * HOUR },
    { label: 'Weekly \u00b7 all models', percentUsed: 27, resetsAt: NOW + 90 * HOUR },
    { label: 'Weekly \u00b7 Fable', percentUsed: 60, resetsAt: NOW + 90 * HOUR },
  ];

  test('--usage accepts the raw payload: one JSON line, five_hour and seven_day', () => {
    withTempDir('usage-cli', (dir) => {
      const file = path.join(dir, 'usage.json');
      fs.writeFileSync(file, JSON.stringify(desktop(rows)));
      fs.utimesSync(file, NOW - 5, NOW - 5);
      const r = run(dir, ['--usage', file]);
      expect(r.code).toBe(0);
      expect(r.out.source).toBe('usage-file');
      expect(r.out.windows.map((w: { name: string }) => w.name)).toEqual(['five_hour', 'seven_day']);
      expect(r.out.plan).toBe('max');
    });
  });

  test.each([
    ['percentUsed 101', [{ label: '5-hour limit', percentUsed: 101, resetsAt: NOW + HOUR }], /five_hour percentUsed/],
    ['no mapped row', [{ label: 'Weekly \u00b7 Fable', percentUsed: 5, resetsAt: NOW + HOUR }], /no 5-hour or weekly/],
  ])('%s exits 2 with a row-specific message', (_l, bad, re) => {
    withTempDir('usage-cli', (dir) => {
      const file = path.join(dir, 'usage.json');
      fs.writeFileSync(file, JSON.stringify(desktop(bad)));
      const r = run(dir, ['--usage', file]);
      expect(r.code).toBe(2);
      expect(r.err).toMatch(re);
      expect(r.err).not.toContain('plan is not none');
    });
  });

  test('a payload mixing the desktop shape with top-level windows exits 2', () => {
    withTempDir('usage-cli', (dir) => {
      const file = path.join(dir, 'usage.json');
      fs.writeFileSync(file, JSON.stringify({ ...desktop(rows), windows }));
      const r = run(dir, ['--usage', file]);
      expect(r.code).toBe(2);
      expect(r.err).toMatch(/mixes the desktop get_usage shape/);
    });
  });

  const expiredRows = rows.map((row) => ({ ...row, resetsAt: NOW - HOUR }));

  test('an expired desktop file falls through to the rate-limit cache', () => {
    withTempDir('usage-cli', (dir) => {
      const file = path.join(dir, 'usage.json');
      fs.writeFileSync(file, JSON.stringify(desktop(expiredRows)));
      fs.utimesSync(file, NOW - 5, NOW - 5);
      const cache = path.join(dir, 'rate-limits.json');
      fs.writeFileSync(cache, JSON.stringify({ rate_limits: { seven_day: { used_percentage: 30, resets_at: NOW + 90 * HOUR } } }));
      fs.utimesSync(cache, NOW - 10, NOW - 10);
      const r = run(dir, ['--usage', file, '--cache', cache, '--host', 'claude']);
      expect(r.code).toBe(0);
      expect(r.out).toMatchObject({ source: 'rate-limit-cache', provider: 'statusline', windows: [{ name: 'seven_day', used_pct: 30, resets_at: NOW + 90 * HOUR }] });
    });
  });

  test('an expired desktop file with no cache reports source none', () => {
    withTempDir('usage-cli', (dir) => {
      const file = path.join(dir, 'usage.json');
      fs.writeFileSync(file, JSON.stringify(desktop(expiredRows)));
      fs.utimesSync(file, NOW - 5, NOW - 5);
      const r = run(dir, ['--usage', file, '--cache', path.join(dir, 'missing.json'), '--host', 'claude']);
      expect(r.code).toBe(0);
      expect(r.out.source).toBe('none');
      expect(r.out.reason).toContain('no current window');
    });
  });
});
