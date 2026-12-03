import { describe, expect, test } from 'bun:test';
import { validateReviewer } from './validators/reviewer.ts';

const payload = (vcode: string) => ({
  status: 'complete',
  findings: [{ vcode, severity: 'WARN', file: 'scripts/x.ts', line: 7, summary: 's' }],
});

// A blank `vcode` cannot be appended to the ledger, so worker-JSON validation refuses it.
describe('finding vcode validation', () => {
  test.each(['', '   '])('a blank vcode %p is an error naming vcode', (vcode) => {
    expect(validateReviewer(payload(vcode))).toEqual(['findings[0].vcode: expected non-empty string']);
  });

  test('a coded finding passes', () => {
    expect(validateReviewer(payload('V-TEST-01'))).toEqual([]);
  });
});
