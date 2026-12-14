import { describe, expect, test } from 'bun:test';
import { mapWithConcurrency } from './bounded-concurrency.ts';

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe('mapWithConcurrency', () => {
  test('returns empty array for empty input without calling fn', async () => {
    let calls = 0;
    const out = await mapWithConcurrency([], 4, async () => {
      calls++;
      return 1;
    });
    expect(out).toEqual([]);
    expect(calls).toBe(0);
  });

  test('rejects invalid concurrency limits', async () => {
    await expect(mapWithConcurrency([1], 0, async (x) => x)).rejects.toThrow(RangeError);
    await expect(mapWithConcurrency([1], -2, async (x) => x)).rejects.toThrow(RangeError);
    await expect(mapWithConcurrency([1], 1.5, async (x) => x)).rejects.toThrow(RangeError);
  });

  test('caps in-flight concurrency and preserves input order when items finish out of order', async () => {
    const items = [1, 2, 3, 4, 5, 6, 7, 8];
    let active = 0;
    let peak = 0;
    const out = await mapWithConcurrency(items, 3, async (item) => {
      active++;
      peak = Math.max(peak, active);
      // Reverse latency so later items in each wave resolve before earlier ones.
      await delay((9 - item) * 5);
      active--;
      return item * 10;
    });
    expect(peak).toBe(3);
    expect(out).toEqual([10, 20, 30, 40, 50, 60, 70, 80]);
  });

  test('stops dispatching new items after the first error and rethrows it', async () => {
    const dispatched: number[] = [];
    const items = Array.from({ length: 12 }, (_, i) => i + 1);
    await expect(
      mapWithConcurrency(items, 3, async (item) => {
        dispatched.push(item);
        await delay(10);
        if (item === 2) throw new Error('boom-2');
        return item;
      }),
    ).rejects.toThrow('boom-2');
    // At most the initial concurrency window of 3 (or 4 if item 1 finished just before item 2 threw) should start; never all 12.
    expect(dispatched.length).toBeLessThanOrEqual(4);
    expect(dispatched).not.toContain(12);
  });
});
