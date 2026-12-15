import { expect, test } from 'bun:test';
import { add } from './math.ts';

test('add sums two numbers', () => {
  expect(add(1, 2)).toBe(3);
});
