import { describe, expect, test } from 'bun:test';
import { STEP_WEIGHT } from './wave-shape.ts';

describe('STEP_WEIGHT', () => {
  test('weighs every worker step and action', () => {
    expect(STEP_WEIGHT).toEqual({
      review: 'light',
      'promote-artifact': 'light',
      'merge-gate': 'light',
      'fix-metadata': 'light',
      'fix-round': 'heavy',
      'ci-fix': 'heavy',
      rebase: 'heavy',
    });
  });

  test('names exactly the worker steps and actions, nothing else', () => {
    expect(Object.keys(STEP_WEIGHT).sort()).toEqual(['ci-fix', 'fix-metadata', 'fix-round', 'merge-gate', 'promote-artifact', 'rebase', 'review']);
  });
});
