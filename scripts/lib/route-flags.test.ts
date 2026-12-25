import { describe, expect, test } from 'bun:test';
import { needsDesign } from './route-flags.ts';

describe('needsDesign', () => {
  test.each([
    ['a set flag', { needs_design: true }, true],
    ['a set flag with high confidence', { needs_design: true, confidence: { design: 95 } }, true],
    ['an unset flag just below the threshold', { needs_design: false, confidence: { design: 69 } }, true],
    ['an unset flag at the threshold', { needs_design: false, confidence: { design: 70 } }, false],
    ['a confidence of zero', { needs_design: false, confidence: { design: 0 } }, true],
    ['no confidence object', { needs_design: false }, false],
    ['a null confidence object', { needs_design: false, confidence: null }, false],
    ['no design confidence', { needs_design: false, confidence: { split: 20 } }, false],
    ['a design confidence that is no number', { needs_design: false, confidence: { design: '55' } }, false],
    ['no route', null, false],
  ])('%s', (_name, route, expected) => {
    expect(needsDesign(route)).toBe(expected);
  });
});
