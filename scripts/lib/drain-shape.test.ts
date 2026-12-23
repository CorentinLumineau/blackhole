import { describe, expect, test } from 'bun:test';
import { drainError } from './drain-shape.ts';

describe('drainError', () => {
  test.each([
    [{ prs: [1, 2] }],
    [{ stale_hours: 24 }],
    [{ prs: [1], stale_hours: 0.5 }],
  ])('accepts %j', (drain) => expect(drainError(drain)).toBeNull());

  test.each([
    [[], 'drain is not an object'],
    [{}, 'drain is empty'],
    [{ pr: [1] }, 'unknown field "pr"'],
    [{ prs: [] }, 'drain prs is not'],
    [{ prs: [1, 1] }, 'drain prs is not'],
    [{ prs: ['1'] }, 'drain prs is not'],
    [{ stale_hours: 0 }, 'drain stale_hours is not a positive number'],
    [{ stale_hours: '24' }, 'drain stale_hours is not a positive number'],
  ])('refuses %j', (drain, reason) => expect(drainError(drain)).toContain(reason));
});
