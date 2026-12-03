import { describe, expect, test } from 'bun:test';
import { DEFAULT_GH_BUDGET, evaluateGhBudget, parseRateLimit } from './gh-budget.ts';

const NOW = 1_800_000_000;
const RESET = NOW + 1800;
const core = (remaining: number, limit = 5000) => ({ limit, remaining, reset: RESET, used: limit - remaining });
const nested = (remaining: number, limit = 5000) => JSON.stringify({ resources: { core: core(remaining, limit) } });

describe('parseRateLimit', () => {
  test('reads resources.core', () => {
    expect(parseRateLimit(nested(4000))).toEqual({ reading: { limit: 5000, remaining: 4000, reset: RESET }, reason: null });
  });
  test('falls back to the top-level rate object', () => {
    const r = parseRateLimit(JSON.stringify({ rate: core(100) }));
    expect(r.reading).toEqual({ limit: 5000, remaining: 100, reset: RESET });
  });
  test.each([['not json'], ['{}'], [JSON.stringify({ resources: { core: { limit: 0, remaining: 0, reset: 1 } } })], [JSON.stringify({ resources: { core: { limit: 5000 } } })]])(
    'unreadable %s is null with a reason',
    (raw) => {
      const r = parseRateLimit(raw);
      expect(r.reading).toBeNull();
      expect(r.reason).toBeTruthy();
    },
  );
});

describe('evaluateGhBudget', () => {
  const at = (remaining: number, t = DEFAULT_GH_BUDGET) => evaluateGhBudget(parseRateLimit(nested(remaining)).reading, NOW, t);
  test('100% remaining is GO', () => {
    const v = at(5000);
    expect(v.verdict).toBe('GO');
    expect(v.wake_at).toBeNull();
    expect(v.remaining_pct).toBe(100);
  });
  test('29% is BACK-OFF', () => expect(at(1450).verdict).toBe('BACK-OFF'));
  test('9% is STOP and wakes at reset', () => {
    const v = at(450);
    expect(v.verdict).toBe('STOP');
    expect(v.wake_at).toBe(RESET);
    expect(v.resets_at).toBe(RESET);
  });
  test('boundaries are strictly below: 30% GO, 10% BACK-OFF', () => {
    expect(at(1500).verdict).toBe('GO');
    expect(at(500).verdict).toBe('BACK-OFF');
    expect(at(499).verdict).toBe('STOP');
  });
  test('custom thresholds are honoured', () => {
    expect(at(4000, { backOffPct: 90, stopPct: 50 }).verdict).toBe('BACK-OFF');
    expect(at(2000, { backOffPct: 90, stopPct: 50 }).verdict).toBe('STOP');
  });
  test('no reading is unavailable with a reason, never a cut', () => {
    const v = evaluateGhBudget(null, NOW, DEFAULT_GH_BUDGET, 'gh failed');
    expect(v.verdict).toBe('unavailable');
    expect(v.reasons[0]).toContain('gh failed');
    expect(v.wake_at).toBeNull();
  });
});
