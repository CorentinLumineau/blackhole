import { describe, expect, test } from 'bun:test';
import { validateReviewer } from './validators/reviewer.ts';

const row = { issue: 7, criterion: 'AC1: x', check: 'grep', result: 'found', verdict: 'PASS' };
const base = { status: 'complete', findings: [] };

describe('validateReviewer criteria[]', () => {
  test('a valid per-member criterion row passes', () => {
    expect(validateReviewer({ ...base, criteria: [row] })).toEqual([]);
  });

  test('absent criteria stays valid', () => {
    expect(validateReviewer(base)).toEqual([]);
  });

  test('an out-of-enum verdict is reported with the row path', () => {
    const errors = validateReviewer({ ...base, criteria: [{ ...row, verdict: 'MAYBE' }] });
    expect(errors.some((e) => e.startsWith('criteria[0].') && e.includes('verdict'))).toBe(true);
  });

  test('a non-numeric issue is reported', () => {
    const errors = validateReviewer({ ...base, criteria: [{ ...row, issue: '7' }] });
    expect(errors.some((e) => e.startsWith('criteria[0].') && e.includes('issue'))).toBe(true);
  });

  test('criteria that is not an array is reported', () => {
    expect(validateReviewer({ ...base, criteria: 'nope' })).toEqual(['criteria: expected array']);
  });
});
