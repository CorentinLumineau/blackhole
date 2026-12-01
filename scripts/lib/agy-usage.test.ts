import { describe, expect, test } from 'bun:test';
import { parseAgyUsage } from './agy-usage.ts';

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

  test('empty output is unreadable', () => {
    const parsed = parseAgyUsage('', '', NOW);
    expect(parsed.windows).toEqual([]);
    expect(parsed.reason).toContain('no five_hour or seven_day');
  });
});
