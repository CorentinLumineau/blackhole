import { describe, expect, test } from 'bun:test';
import { formatAgyNotFoundReason, parseAgyUsage, resolveAgyBin, runAgyUsage } from './agy-usage.ts';

const NOW = 1_800_000_000;

describe('parseAgyUsage', () => {
  test('accepts a Blackhole-shaped windows payload', () => {
    const parsed = parseAgyUsage(
      JSON.stringify({
        plan: 'unknown',
        windows: [
          { name: 'five_hour', used_pct: 40, resets_at: NOW + 2 * 3600 },
          { name: 'seven_day', used_pct: 10, resets_at: NOW + 90 * 3600 },
        ],
      }),
      '',
      NOW,
    );
    expect(parsed.reason).toBeNull();
    expect(parsed.windows).toEqual([
      { name: 'five_hour', used_pct: 40, resets_at: NOW + 2 * 3600 },
      { name: 'seven_day', used_pct: 10, resets_at: NOW + 90 * 3600 },
    ]);
  });

  test('walks percentUsed / resetsAt and 5h vs weekly labels', () => {
    const parsed = parseAgyUsage(
      JSON.stringify({
        quotas: [
          { name: '5h session', percentUsed: 55, resetsAt: NOW + 3600 },
          { label: 'weekly cap', used_percentage: 12, resets_at: NOW + 86400 * 4 },
        ],
      }),
      '',
      NOW,
    );
    expect(parsed.windows).toEqual([
      { name: 'five_hour', used_pct: 55, resets_at: NOW + 3600 },
      { name: 'seven_day', used_pct: 12, resets_at: NOW + 86400 * 4 },
    ]);
  });

  test('unwraps a {response: "<json>"} envelope', () => {
    const inner = JSON.stringify({
      windows: [{ name: 'five_hour', used_pct: 1, resets_at: NOW + 1000 }],
    });
    const parsed = parseAgyUsage(JSON.stringify({ response: inner, status: 'SUCCESS' }), '', NOW);
    expect(parsed.windows).toEqual([{ name: 'five_hour', used_pct: 1, resets_at: NOW + 1000 }]);
  });

  test('parses stderr RESOURCE_EXHAUSTED and Resets in for the 5-hour window', () => {
    const parsed = parseAgyUsage('', 'RESOURCE_EXHAUSTED: Individual quota reached. Resets in 2h 10m', NOW);
    expect(parsed.windows).toEqual([{ name: 'five_hour', used_pct: 100, resets_at: NOW + 2 * 3600 + 10 * 60 }]);
  });

  test('a reset more than five hours away is the weekly window', () => {
    const parsed = parseAgyUsage('', 'RESOURCE_EXHAUSTED. Resets in 3d 2h', NOW);
    expect(parsed.windows[0]).toMatchObject({ name: 'seven_day', used_pct: 100 });
    expect(parsed.windows[0].resets_at).toBe(NOW + 3 * 86400 + 2 * 3600);
  });

  test('parses real agy -p /usage --output-format json payload with remaining_fraction', () => {
    const now = Math.floor(Date.parse('2026-12-01T10:00:00Z') / 1000);
    const payload = {
      conversation_id: '',
      status: 'SUCCESS',
      response:
        'Gemini Models\tWeekly Limit Remaining\t100%\t2026-12-08T09:35:36Z\n' +
        'Gemini Models\tFive Hour Limit Remaining\t99%\t2026-12-01T14:35:36Z\n' +
        'Claude and GPT models\tWeekly Limit Remaining\t100%\t1970-01-01T00:00:00Z\n' +
        'Claude and GPT models\tFive Hour Limit Remaining\t100%\t1970-01-01T00:00:00Z\n',
      command: {
        name: 'usage',
        data: {
          groups: [
            {
              name: 'Gemini Models',
              buckets: [
                {
                  id: 'gemini-weekly',
                  name: 'Weekly Limit Remaining',
                  window: 'weekly',
                  remaining_fraction: 0.9963521361351013,
                  reset_time: '2026-12-08T09:35:36Z',
                },
                {
                  id: 'gemini-5h',
                  name: 'Five Hour Limit Remaining',
                  window: '5h',
                  remaining_fraction: 0.9854084253311157,
                  reset_time: '2026-12-01T14:35:36Z',
                },
              ],
            },
            {
              name: 'Claude and GPT models',
              buckets: [
                {
                  id: '3p-weekly',
                  name: 'Weekly Limit Remaining',
                  window: 'weekly',
                  remaining_fraction: 1,
                  reset_time: '1970-01-01T00:00:00Z',
                },
                {
                  id: '3p-5h',
                  name: 'Five Hour Limit Remaining',
                  window: '5h',
                  remaining_fraction: 1,
                  reset_time: '1970-01-01T00:00:00Z',
                },
              ],
            },
          ],
        },
      },
    };
    const parsed = parseAgyUsage(JSON.stringify(payload), '', now);
    expect(parsed.reason).toBeNull();
    expect(parsed.windows).toEqual([
      { name: 'five_hour', used_pct: 1.46, resets_at: Math.floor(Date.parse('2026-12-01T14:35:36Z') / 1000) },
      { name: 'seven_day', used_pct: 0.36, resets_at: Math.floor(Date.parse('2026-12-08T09:35:36Z') / 1000) },
    ]);
  });

  test('ignores epoch-0 / expired buckets even when they precede an active 0%-used bucket', () => {
    const now = Math.floor(Date.parse('2026-12-01T10:00:00Z') / 1000);
    const payload = {
      status: 'SUCCESS',
      command: {
        name: 'usage',
        data: {
          groups: [
            {
              name: 'Claude and GPT models',
              buckets: [
                {
                  id: '3p-weekly',
                  name: 'Weekly Limit Remaining',
                  window: 'weekly',
                  remaining_fraction: 1,
                  reset_time: '1970-01-01T00:00:00Z',
                },
                {
                  id: '3p-5h',
                  name: 'Five Hour Limit Remaining',
                  window: '5h',
                  remaining_fraction: 0.2,
                  reset_time: '1970-01-01T00:00:00Z',
                },
              ],
            },
            {
              name: 'Gemini Models',
              buckets: [
                {
                  id: 'gemini-weekly',
                  name: 'Weekly Limit Remaining',
                  window: 'weekly',
                  remaining_fraction: 1,
                  reset_time: '2026-12-08T09:35:36Z',
                },
                {
                  id: 'gemini-5h',
                  name: 'Five Hour Limit Remaining',
                  window: '5h',
                  remaining_fraction: 1,
                  reset_time: '2026-12-01T14:35:36Z',
                },
              ],
            },
          ],
        },
      },
    };
    const parsed = parseAgyUsage(JSON.stringify(payload), '', now);
    expect(parsed.reason).toBeNull();
    expect(parsed.windows).toEqual([
      { name: 'five_hour', used_pct: 0, resets_at: Math.floor(Date.parse('2026-12-01T14:35:36Z') / 1000) },
      { name: 'seven_day', used_pct: 0, resets_at: Math.floor(Date.parse('2026-12-08T09:35:36Z') / 1000) },
    ]);
  });

  test('empty output is unreadable', () => {
    const parsed = parseAgyUsage('', '', NOW);
    expect(parsed.windows).toEqual([]);
    expect(parsed.reason).toContain('no five_hour or seven_day');
  });
});

describe('runAgyUsage', () => {
  test('resolves AGY_BIN override and falls back to agy', () => {
    expect(resolveAgyBin({})).toBe('agy');
    expect(resolveAgyBin({ AGY_BIN: '   ' })).toBe('agy');
    expect(resolveAgyBin({ AGY_BIN: '/opt/bin/agy' })).toBe('/opt/bin/agy');
  });

  test('reports a clear not-found reason on ENOENT', () => {
    const enoent = Object.assign(new Error('spawnSync agy ENOENT'), { code: 'ENOENT' });
    const fakeSpawn = (() => ({
      pid: 0,
      output: [],
      stdout: '',
      stderr: '',
      status: null,
      signal: null,
      error: enoent,
    })) as unknown as Parameters<typeof runAgyUsage>[1];

    const run = runAgyUsage({}, fakeSpawn);
    expect(run.ok).toBe(false);
    expect(run.code).toBe(-1);
    expect(run.errorCode).toBe('ENOENT');
    expect(run.stderr).toBe(formatAgyNotFoundReason('agy'));
    expect(run.stderr).toContain('--usage-file');
  });

  test('passes AGY_BIN to spawn and strips GEMINI_API_KEY from child env', () => {
    let seenBin = '';
    let seenEnv: Record<string, string | undefined> | undefined;
    const fakeSpawn = ((bin: string, _args: string[], opts: { env?: Record<string, string | undefined> }) => {
      seenBin = bin;
      seenEnv = opts.env;
      return { pid: 1, output: [], stdout: '{}', stderr: '', status: 0, signal: null };
    }) as unknown as Parameters<typeof runAgyUsage>[1];

    const run = runAgyUsage({ AGY_BIN: '/custom/agy', GEMINI_API_KEY: 'secret' }, fakeSpawn);
    expect(run.ok).toBe(true);
    expect(seenBin).toBe('/custom/agy');
    expect(seenEnv?.ANTIGRAVITY).toBe('1');
    expect(seenEnv?.GEMINI_API_KEY).toBeUndefined();
  });

  const captureSpawnEnv = (env: Record<string, string | undefined>) => {
    let seenEnv: Record<string, string | undefined> | undefined;
    const fakeSpawn = ((_bin: string, _args: string[], opts: { env?: Record<string, string | undefined> }) => {
      seenEnv = opts.env;
      return { pid: 1, output: [], stdout: '{}', stderr: '', status: 0, signal: null };
    }) as unknown as Parameters<typeof runAgyUsage>[1];
    runAgyUsage(env, fakeSpawn);
    return seenEnv;
  };

  test('strips SSH_* vars when DBUS_SESSION_BUS_ADDRESS and DISPLAY or WAYLAND_DISPLAY are set', () => {
    const ssh = { SSH_CONNECTION: '10.0.0.1 22 10.0.0.2 22', SSH_CLIENT: '10.0.0.1 22 22', SSH_TTY: '/dev/pts/0' };
    for (const display of [{ DISPLAY: ':0' }, { WAYLAND_DISPLAY: 'wayland-0' }]) {
      const seen = captureSpawnEnv({ ...ssh, DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus', ...display });
      expect(seen?.SSH_CONNECTION).toBeUndefined();
      expect(seen?.SSH_CLIENT).toBeUndefined();
      expect(seen?.SSH_TTY).toBeUndefined();
    }
  });

  test('preserves SSH_* vars in headless SSH sessions without a desktop keyring bus', () => {
    const ssh = { SSH_CONNECTION: '10.0.0.1 22 10.0.0.2 22', SSH_CLIENT: '10.0.0.1 22 22', SSH_TTY: '/dev/pts/0' };
    for (const extra of [{}, { DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus' }, { DISPLAY: ':0' }]) {
      const seen = captureSpawnEnv({ ...ssh, ...extra });
      expect(seen?.SSH_CONNECTION).toBe(ssh.SSH_CONNECTION);
      expect(seen?.SSH_CLIENT).toBe(ssh.SSH_CLIENT);
      expect(seen?.SSH_TTY).toBe(ssh.SSH_TTY);
    }
  });
});
