import { describe, expect, test } from 'bun:test';
import { validateReviewer } from './validators/reviewer.ts';

const base = { status: 'complete', findings: [] };
const recheck = { finding_id: 'F-00001', verdict: 'fixed', evidence: 'a.ts:12 checks the input' };
const verification = { finding_id: 'V1', verdict: 'refuted', evidence: 'input is checked at a.ts:40' };

describe.each([
  ['recheck', recheck, ['fixed', 'not_fixed']],
  ['verification', verification, ['confirmed', 'refuted']],
] as const)('validateReviewer %s[]', (field, entry, verdicts) => {
  const errorsOf = (...rows: unknown[]): string[] => validateReviewer({ ...base, [field]: rows });

  test('each verdict of the schema passes, and so does a return without the array', () => {
    for (const verdict of verdicts) expect(errorsOf({ ...entry, verdict })).toEqual([]);
    expect(validateReviewer(base)).toEqual([]);
  });

  test.each(['not-fixed', 'FIXED', '', undefined, null])('the verdict %p is refused, and the entry is named', (verdict) => {
    const errors = errorsOf(entry, { ...entry, verdict });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toStartWith(`${field}[1].verdict: `);
  });

  test.each(['finding_id', 'evidence'])('an entry without %s is refused', (name) => {
    expect(errorsOf({ ...entry, [name]: undefined })).toEqual([`${field}[0].${name}: expected non-empty string`]);
  });

  test('a value that is no array is refused', () => {
    expect(validateReviewer({ ...base, [field]: entry })).toEqual([`${field}: expected array`]);
  });
});
