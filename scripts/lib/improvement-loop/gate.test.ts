import { describe, expect, test } from 'bun:test';
import { median, reachesMinDelta, regresses, reproduces } from './gate.ts';

const count = { direction: 'lower', min_delta: 1, runs: 1 } as const;
const timing = { direction: 'lower', min_delta: '5%', runs: 3 } as const;
const coverage = { direction: 'higher', min_delta: 0.1, runs: 1 } as const;

describe('reachesMinDelta', () => {
  test('keeps a gain equal to min_delta, in either direction', () => {
    expect(reachesMinDelta(count, 10, 9)).toBe(true);
    expect(reachesMinDelta(coverage, 80.2, 80.3)).toBe(true);
    expect(reachesMinDelta(timing, 100, 95)).toBe(true);
  });
  test('refuses a smaller gain, no change and a move the wrong way', () => {
    expect(reachesMinDelta(timing, 100, 96)).toBe(false);
    expect(reachesMinDelta(count, 10, 10)).toBe(false);
    expect(reachesMinDelta(coverage, 80, 79)).toBe(false);
  });
  test('a percentage of a zero baseline never keeps an unchanged value', () => {
    expect(reachesMinDelta({ ...timing, direction: 'higher' }, 0, 0)).toBe(false);
  });
});

describe('regresses', () => {
  test('any loss on an exact count, only a loss beyond min_delta on a timing', () => {
    expect(regresses(count, 10, 11)).toBe(true);
    expect(regresses(count, 10, 10)).toBe(false);
    expect(regresses(timing, 100, 104)).toBe(false);
    expect(regresses(timing, 100, 106)).toBe(true);
  });
});

describe('reproduces', () => {
  test('an exact count must show the whole claimed gain; a moved baseline is fine', () => {
    expect(reproduces(count, { before: 10, after: 5 }, { before: 12, after: 7 })).toBe(true);
    expect(reproduces(count, { before: 10, after: 5 }, { before: 10, after: 6 })).toBe(false);
  });
  test('a gain counts upwards when higher is better', () => {
    expect(reproduces(coverage, { before: 80, after: 82 }, { before: 80, after: 82 })).toBe(true);
    expect(reproduces(coverage, { before: 80, after: 82 }, { before: 80, after: 81 })).toBe(false);
  });
  test('a timing may fall short by min_delta', () => {
    expect(reproduces(timing, { before: 100, after: 80 }, { before: 100, after: 84 })).toBe(true);
    expect(reproduces(timing, { before: 100, after: 80 }, { before: 100, after: 86 })).toBe(false);
  });
});

test('median ignores an outlier and does not sort as text', () => expect(median([100, 9, 10])).toBe(10));
