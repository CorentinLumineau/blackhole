import { describe, expect, test } from 'bun:test';
import {
  formatAgyNotFoundReason,
  mergeNormalizedWindows,
  parseAgyUsage,
  parseAgyUsageGroups,
  resolveAgyBin,
  resolveAgyUsageGroup,
  runAgyUsage,
  type WindowMap,
} from './agy-usage.ts';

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

  describe('model group scoping (issue #2369)', () => {
    const now = Math.floor(Date.parse('2026-12-14T10:00:00Z') / 1000);
    const geminiWeeklyReset = Math.floor(Date.parse('2026-12-21T10:00:00Z') / 1000);
    const gemini5hReset = Math.floor(Date.parse('2026-12-14T15:00:00Z') / 1000);
    const thirdPartyWeeklyReset = Math.floor(Date.parse('2026-12-20T18:00:00Z') / 1000);
    const twoGroupPayload = JSON.stringify({
      conversation_id: '',
      status: 'SUCCESS',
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
                  remaining_fraction: 0.926508367061615,
                  reset_time: '2026-12-21T10:00:00Z',
                },
                {
                  id: 'gemini-5h',
                  name: 'Five Hour Limit Remaining',
                  window: '5h',
                  remaining_fraction: 0.957330048084259,
                  reset_time: '2026-12-14T15:00:00Z',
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
                  remaining_fraction: 0,
                  reset_time: '2026-12-20T18:00:00Z',
                },
              ],
            },
          ],
        },
      },
    });

    test.each(['Gemini Models', 'gemini models', 'gemini'])('scopes to Gemini Models via group=%s without collapsing 3p 100%', (selector) => {
      const parsed = parseAgyUsage(twoGroupPayload, '', now, { group: selector });
      expect(parsed.reason).toBeNull();
      expect(parsed.windows).toEqual([
        { name: 'five_hour', used_pct: 4.27, resets_at: gemini5hReset },
        { name: 'seven_day', used_pct: 7.35, resets_at: geminiWeeklyReset },
      ]);
      expect(parsed.groups).toEqual({
        'Gemini Models': [
          { name: 'five_hour', used_pct: 4.27, resets_at: gemini5hReset },
          { name: 'seven_day', used_pct: 7.35, resets_at: geminiWeeklyReset },
        ],
        'Claude and GPT models': [
          { name: 'seven_day', used_pct: 100, resets_at: thirdPartyWeeklyReset },
        ],
      });
    });

    test.each(['Claude and GPT models', '3p', 'claude', 'gpt'])('scopes to Claude and GPT models via group=%s', (selector) => {
      const parsed = parseAgyUsage(twoGroupPayload, '', now, { group: selector });
      expect(parsed.reason).toBeNull();
      expect(parsed.windows).toEqual([
        { name: 'seven_day', used_pct: 100, resets_at: thirdPartyWeeklyReset },
      ]);
    });

    test('resolves group from AGY_USAGE_GROUP, AGY_MODEL, and ANTIGRAVITY_MODEL', () => {
      expect(resolveAgyUsageGroup({})).toBeNull();
      expect(resolveAgyUsageGroup({ AGY_USAGE_GROUP: 'Gemini Models' })).toBe('Gemini Models');
      expect(resolveAgyUsageGroup({ AGY_USAGE_GROUP: 'gemini', AGY_MODEL: 'claude-sonnet-4-6' })).toBe('gemini');
      expect(resolveAgyUsageGroup({ AGY_MODEL: 'gemini-2.5-pro' })).toBe('gemini');
      expect(resolveAgyUsageGroup({ AGY_MODEL: '   ', ANTIGRAVITY_MODEL: 'gemini-2.5-pro' })).toBe('gemini');
      expect(resolveAgyUsageGroup({ AGY_MODEL: '', ANTIGRAVITY_MODEL: 'claude-opus-4-6' })).toBe('3p');
      expect(resolveAgyUsageGroup({ ANTIGRAVITY_MODEL: 'claude-opus-4-6' })).toBe('3p');
      expect(resolveAgyUsageGroup({ ANTIGRAVITY_MODEL: 'gpt-5' })).toBe('3p');

      const fromEnv = parseAgyUsage(twoGroupPayload, '', now, { env: { AGY_USAGE_GROUP: 'gemini' } });
      expect(fromEnv.reason).toBeNull();
      expect(fromEnv.windows).toEqual([
        { name: 'five_hour', used_pct: 4.27, resets_at: gemini5hReset },
        { name: 'seven_day', used_pct: 7.35, resets_at: geminiWeeklyReset },
      ]);
    });

    test('parseAgyUsage is pure and ignores ambient process.env unless env is passed', () => {
      const prev = process.env.AGY_USAGE_GROUP;
      process.env.AGY_USAGE_GROUP = 'nonexistent-ambient-group';
      try {
        const parsed = parseAgyUsage(twoGroupPayload, '', now);
        expect(parsed.reason).toBeNull();
        expect(parsed.group).toBeNull();
        expect(parsed.windows).toEqual([
          { name: 'five_hour', used_pct: 4.27, resets_at: gemini5hReset },
          { name: 'seven_day', used_pct: 100, resets_at: thirdPartyWeeklyReset },
        ]);
      } finally {
        if (prev === undefined) delete process.env.AGY_USAGE_GROUP;
        else process.env.AGY_USAGE_GROUP = prev;
      }
    });

    test('surfaces JSON RESOURCE_EXHAUSTED + Resets in with zero buckets even when group is requested', () => {
      const jsonErr = JSON.stringify({
        status: 'ERROR',
        error: 'RESOURCE_EXHAUSTED: Individual quota reached. Resets in 2h 10m',
      });
      const parsed = parseAgyUsage(jsonErr, '', now, { group: 'gemini' });
      expect(parsed.reason).toBeNull();
      expect(parsed.windows).toEqual([{ name: 'five_hour', used_pct: 100, resets_at: now + 2 * 3600 + 10 * 60 }]);
    });

    test('fails closed on an unknown group instead of falling back to another group', () => {
      const parsed = parseAgyUsage(twoGroupPayload, '', now, { group: 'nonexistent-group' });
      expect(parsed.windows).toEqual([]);
      expect(parsed.reason).toContain('nonexistent-group');
      expect(parsed.reason).toContain('Gemini Models');
      expect(parsed.reason).toContain('Claude and GPT models');
    });

    test('scopes flat bucket payloads using bucket id prefixes (gemini- vs 3p-)', () => {
      const flatPayload = JSON.stringify({
        buckets: [
          { id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.926508367061615, reset_time: '2026-12-21T10:00:00Z' },
          { id: 'gemini-5h', window: '5h', remaining_fraction: 0.957330048084259, reset_time: '2026-12-14T15:00:00Z' },
          { id: '3p-weekly', window: 'weekly', remaining_fraction: 0, reset_time: '2026-12-20T18:00:00Z' },
        ],
      });
      const gemini = parseAgyUsage(flatPayload, '', now, { group: 'gemini' });
      expect(gemini.windows).toEqual([
        { name: 'five_hour', used_pct: 4.27, resets_at: gemini5hReset },
        { name: 'seven_day', used_pct: 7.35, resets_at: geminiWeeklyReset },
      ]);
      const thirdParty = parseAgyUsage(flatPayload, '', now, { group: 'claude' });
      expect(thirdParty.windows).toEqual([
        { name: 'seven_day', used_pct: 100, resets_at: thirdPartyWeeklyReset },
      ]);
    });

    test('unscoped parse preserves backward-compatible max aggregation while exposing per-group windows', () => {
      const parsed = parseAgyUsage(twoGroupPayload, '', now, { env: {} });
      expect(parsed.reason).toBeNull();
      expect(parsed.windows).toEqual([
        { name: 'five_hour', used_pct: 4.27, resets_at: gemini5hReset },
        { name: 'seven_day', used_pct: 100, resets_at: thirdPartyWeeklyReset },
      ]);
      expect(parseAgyUsageGroups(twoGroupPayload, '', now)).toEqual({
        'Gemini Models': [
          { name: 'five_hour', used_pct: 4.27, resets_at: gemini5hReset },
          { name: 'seven_day', used_pct: 7.35, resets_at: geminiWeeklyReset },
        ],
        'Claude and GPT models': [
          { name: 'seven_day', used_pct: 100, resets_at: thirdPartyWeeklyReset },
        ],
      });
    });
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

describe('payload field variants', () => {
  const only = (window: Record<string, unknown>) =>
    parseAgyUsage(JSON.stringify({ windows: [{ name: 'five_hour', ...window }] }), '', NOW).windows;

  test.each([
    ['a percent string', { used_pct: '35%' }, 35],
    ['a remaining percentage', { remainingPercent: 80 }, 20],
    ['a remaining fraction', { remaining_fraction: 0.25 }, 75],
    ['a fractional utilization', { utilization: 0.5 }, 50],
  ])('reads usage from %s', (_label, fields, used) => {
    expect(only({ ...fields, resets_at: NOW + 60 }).map((w) => w.used_pct)).toEqual([used]);
  });

  test.each([
    ['boolean', { used_pct: true }],
    ['non-numeric text', { used_pct: 'lots' }],
    ['out of range', { used_pct: 250, remaining_fraction: 7, remaining_pct: -1 }],
    ['empty remaining_fraction', { remaining_fraction: '' }],
    ['whitespace remaining_fraction', { remaining_fraction: '   ' }],
    ['bare percent remaining_fraction', { remaining_fraction: '%' }],
    ['padded percent remaining_fraction', { remaining_fraction: ' % ' }],
    ['empty remainingFraction', { remainingFraction: '' }],
    ['empty remaining_pct', { remaining_pct: '' }],
    ['whitespace remaining_pct', { remaining_pct: '   ' }],
    ['bare percent remaining_pct', { remaining_pct: '%' }],
    ['padded percent remainingPercent', { remainingPercent: ' % ' }],
    ['empty used_pct', { used_pct: '' }],
    ['whitespace used_pct', { used_pct: '   ' }],
    ['bare percent used_pct', { used_pct: '%' }],
    ['empty utilization', { utilization: '' }],
    ['bare percent utilization', { utilization: '%' }],
  ])('drops a window whose usage is %s', (_label, fields) => {
    expect(only({ ...fields, resets_at: NOW + 60 })).toEqual([]);
  });

  test('blank remaining_fraction does not trigger false 100% exhaustion (issue #3532)', () => {
    const parsed = parseAgyUsage(
      JSON.stringify({ quotas: [{ name: '5h', remaining_fraction: '', resets_at: NOW + 3600 }] }),
      '',
      NOW,
    );
    expect(parsed.windows).toEqual([]);
    expect(parsed.reason).toContain('no five_hour or seven_day');
  });

  test.each([
    ['empty used_pct falls through to used_percentage', { used_pct: '', used_percentage: 42 }, 42],
    ['whitespace used_pct falls through to remaining_fraction', { used_pct: '   ', remaining_fraction: 0.25 }, 75],
    ['bare % used_pct falls through to remaining_pct', { used_pct: '%', remaining_pct: '80%' }, 20],
    ['padded % used_pct falls through to utilization', { used_pct: ' % ', utilization: 0.35 }, 35],
    ['empty remaining_fraction falls through to remaining_pct', { remaining_fraction: '', remaining_pct: 70 }, 30],
  ])('%s', (_label, fields, expectedUsed) => {
    expect(only({ ...fields, resets_at: NOW + 3600 }).map((w) => w.used_pct)).toEqual([expectedUsed]);
  });

  test.each([
    ['1% utilization string', { utilization: '1%' }, 1],
    ['padded 1% utilization string', { utilization: ' 1% ' }, 1],
    ['0.5% utilization string', { utilization: '0.5%' }, 0.5],
    ['1.5% utilization string', { utilization: '1.5%' }, 1.5],
    ['0% utilization string', { utilization: '0%' }, 0],
    ['50% utilization string', { utilization: '50%' }, 50],
    ['100% utilization string', { utilization: '100%' }, 100],
    ['ratio string 0.5 utilization', { utilization: '0.5' }, 50],
    ['ratio string 1 utilization', { utilization: '1' }, 100],
    ['ratio number 1 utilization', { utilization: 1 }, 100],
    ['ratio number 1.2 utilization', { utilization: 1.2 }, 120],
    ['1% remaining_fraction string', { remaining_fraction: '1%' }, 99],
    ['0.5% remaining_fraction string', { remaining_fraction: '0.5%' }, 99.5],
    ['1.5% remaining_fraction string', { remaining_fraction: '1.5%' }, 98.5],
    ['80% remaining_fraction string', { remaining_fraction: '80%' }, 20],
    ['genuine zero used_pct string', { used_pct: '0' }, 0],
    ['genuine zero remaining_fraction string', { remaining_fraction: '0' }, 100],
    ['genuine zero remaining_pct percent string', { remaining_pct: '0%' }, 100],
  ])('parses %s without mis-scaling (issue #3532)', (_label, fields, expectedUsed) => {
    const parsed = parseAgyUsage(
      JSON.stringify({ quotas: [{ name: '5h', ...fields, resets_at: NOW + 3600 }] }),
      '',
      NOW,
    );
    expect(parsed.windows).toEqual([{ name: 'five_hour', used_pct: expectedUsed, resets_at: NOW + 3600 }]);
  });

  test.each([
    ['epoch text', { resetsAt: `${NOW + 90}.5` }, NOW + 90],
    ['an ISO date', { reset_time: new Date((NOW + 120) * 1000).toISOString() }, NOW + 120],
  ])('reads the reset time from %s', (_label, fields, resets) => {
    expect(only({ used_pct: 1, ...fields }).map((w) => w.resets_at)).toEqual([resets]);
  });

  test('an envelope whose response is not JSON is parsed as it stands', () => {
    const parsed = parseAgyUsage(
      JSON.stringify({ response: 'sorry', windows: [{ name: 'five_hour', used_pct: 3, resets_at: NOW + 60 }] }),
      '',
      NOW,
    );
    expect(parsed.windows).toEqual([{ name: 'five_hour', used_pct: 3, resets_at: NOW + 60 }]);
  });
});

describe('resolveAgyUsageGroup', () => {
  test.each([
    [{ AGY_USAGE_GROUP: ' custom ', AGY_MODEL: 'gemini-3' }, 'custom'],
    [{ AGY_MODEL: 'Gemini 3 Pro' }, 'gemini'],
    [{ ANTIGRAVITY_MODEL: 'claude-sonnet' }, '3p'],
    [{ AGY_MODEL: 'mistral' }, null],
    [{}, null],
  ])('%o resolves to %s', (env, group) => {
    expect(resolveAgyUsageGroup(env)).toBe(group);
  });
});

describe('mergeNormalizedWindows', () => {
  test('merges five_hour and seven_day windows and ignores per-model windows', () => {
    const windows: WindowMap = {};
    mergeNormalizedWindows(
      {
        plan: 'max',
        windows: [
          { name: 'five_hour', used_pct: 25, resets_at: NOW + 3600 },
          { name: 'seven_day', used_pct: 60, resets_at: NOW + 86400 * 3 },
          { name: 'seven_day_opus', used_pct: 90, resets_at: NOW + 86400 * 3 },
        ],
      },
      windows,
    );
    expect(windows).toEqual({
      five_hour: { name: 'five_hour', used_pct: 25, resets_at: NOW + 3600 },
      seven_day: { name: 'seven_day', used_pct: 60, resets_at: NOW + 86400 * 3 },
    });
  });

  test('merges desktop rate_limits payloads into WindowMap', () => {
    const windows: WindowMap = {};
    mergeNormalizedWindows(
      {
        rate_limits: {
          five_hour: { utilization: 0.35, resets_at: NOW + 1800 },
          seven_day: { used_percentage: 15, resetsAt: NOW + 86400 * 2 },
        },
      },
      windows,
    );
    expect(windows).toEqual({
      five_hour: { name: 'five_hour', used_pct: 35, resets_at: NOW + 1800 },
      seven_day: { name: 'seven_day', used_pct: 15, resets_at: NOW + 86400 * 2 },
    });
  });

  test('ignores UsageFileError for non-normalized payloads without mutating windows', () => {
    const existing = { name: 'five_hour', used_pct: 12, resets_at: NOW + 600 };
    const windows: WindowMap = { five_hour: existing };
    mergeNormalizedWindows({ unrelated: true }, windows);
    mergeNormalizedWindows({ windows: [{ name: 'five_hour', used_pct: 999, resets_at: NOW + 60 }] }, windows);
    expect(windows).toEqual({ five_hour: existing });
  });

  test('rethrows non-UsageFileError exceptions from payload inspection', () => {
    const hostile = Object.defineProperty({}, 'plan', {
      enumerable: true,
      get() {
        throw new TypeError('unexpected getter failure');
      },
    });
    expect(() => mergeNormalizedWindows(hostile, {})).toThrow(new TypeError('unexpected getter failure'));
  });

  test('parseAgyUsage skips normalized-window merge when scoped to a group', () => {
    const payload = JSON.stringify({
      plan: 'pro',
      windows: [{ name: 'five_hour', used_pct: 40, resets_at: NOW + 3600 }],
    });
    expect(parseAgyUsage(payload, '', NOW).windows).toEqual([
      { name: 'five_hour', used_pct: 40, resets_at: NOW + 3600 },
    ]);
    const scoped = parseAgyUsage(payload, '', NOW, { group: 'gemini' });
    expect(scoped.windows).toEqual([]);
    expect(scoped.reason).toContain('group "gemini"');
  });
});
