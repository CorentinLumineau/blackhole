import { describe, expect, test } from 'bun:test';
import {
  validateAcResult,
  validateAcResultsArray,
  validateCompanionRepairEntry,
  validateCompanionRepairsArray,
  validateConflictHunkEntry,
  validateConflictHunksArray,
  validateDecisionRecord,
  validateDecisionRecordsArray,
  validateFinding,
  validateFindingsArray,
  validatePartialResult,
  validateRoleEnvelope,
  validateVerificationLegEntry,
  validateVerificationLegsArray,
  validateVisualEvidenceArray,
  validateVisualEvidenceEntry,
} from './shared-validators.ts';

describe('validateFinding', () => {
  const finding = (over: Record<string, unknown> = {}) => ({ vcode: 'V-SCOPE-02', severity: 'BLOCK', file: 'a.ts', line: 1, summary: 's', ...over });

  test('a BLOCK finding names a file; a lower one may leave it empty', () => {
    expect(validateFinding(finding(), 'findings[0]')).toEqual([]);
    expect(validateFinding(finding({ file: '' }), 'findings[0]')).toEqual(['findings[0].file: a BLOCK finding requires a non-empty file']);
    expect(validateFinding(finding({ file: '', severity: 'WARN' }), 'findings[0]')).toEqual([]);
  });
});

describe('validatePartialResult', () => {
  const partial = (over: Record<string, unknown> = {}) => ({
    phase_reached: 'implement',
    partial_result: { work_done: 'a', work_remaining: 'b', worktree_disposition: 'pushed', branch: 'blackhole/issue-1', ...over },
  });

  test('a pushed return names its branch', () => {
    expect(validatePartialResult(partial())).toEqual([]);
    expect(validatePartialResult(partial({ branch: '' }))).toEqual(['partial_result.branch: expected non-empty string']);
  });

  test.each(['clean', 'dirty-uncommitted'])('a %s return names no branch, because nobody can fetch it', (worktree_disposition) => {
    expect(validatePartialResult(partial({ worktree_disposition, branch: null }))).toEqual([]);
    expect(validatePartialResult(partial({ worktree_disposition }))).toEqual(['partial_result.branch: expected null when worktree_disposition is not "pushed"']);
  });
});

describe('list validators refuse non-arrays, non-objects and bad enum values', () => {
  const objectValidators = {
    validateDecisionRecord,
    validateAcResult,
    validateVisualEvidenceEntry,
    validateVerificationLegEntry,
    validateCompanionRepairEntry,
    validateConflictHunkEntry,
    validateFinding,
  };

  test.each(Object.entries(objectValidators))('%s refuses a non-object', (_name, validate) => {
    expect(validate('x', 'p[0]')).toEqual(['p[0]: expected object']);
  });

  test.each(
    Object.entries({
      validateFindingsArray,
      validateDecisionRecordsArray,
      validateAcResultsArray,
      validateVisualEvidenceArray,
      validateVerificationLegsArray,
      validateCompanionRepairsArray,
      validateConflictHunksArray,
    }),
  )('%s refuses a non-array and indexes each entry', (_name, validate) => {
    expect(validate({}, 'list')).toEqual(['list: expected array']);
    expect(validate([1, 2], 'list')).toEqual(['list[0]: expected object', 'list[1]: expected object']);
    expect(validate([], 'list')).toEqual([]);
  });

  test('a finding checks the types of its optional fields and locations', () => {
    const errors = validateFinding(
      { vcode: 'V-X-01', severity: 'WARN', file: 'a', line: 1, summary: 's', verification_mode: 1, origin: 2, cited_value: 3, declared_set_ref: 'x', locations: [5, { file: '', line: '1' }] },
      'f',
    );
    expect(errors).toEqual([
      'f.verification_mode: expected string',
      'f.origin: expected string',
      'f.cited_value: expected string',
      'f.declared_set_ref: expected "<set file>#<axis>"',
      'f.locations[0]: expected object',
      'f.locations[1].file: expected non-empty string',
      'f.locations[1].line: expected number',
    ]);
  });

  test('a partial result needs an object payload', () => {
    expect(validatePartialResult({ phase_reached: 'implement' })).toEqual(['partial_result: required']);
    expect(validatePartialResult({ phase_reached: 'implement', partial_result: 1 })).toEqual(['partial_result: expected object']);
  });
});

describe('validateRoleEnvelope', () => {
  const STATUSES = ['complete', 'error', 'partial'] as const;
  const validPartial = {
    status: 'partial',
    phase_reached: 'implement',
    partial_result: { work_done: 'a', work_remaining: 'b', worktree_disposition: 'clean', branch: null },
  };

  test('refuses a non-object payload before invoking checkBody', () => {
    let called = false;
    const errors = validateRoleEnvelope('not-an-object', STATUSES, () => {
      called = true;
    });
    expect(errors).toEqual(['payload: expected object']);
    expect(called).toBe(false);
  });

  test('validates required string status against allowedStatuses and still runs checkBody on non-partial', () => {
    expect(validateRoleEnvelope({}, STATUSES, (_data, errors) => errors.push('body: checked'))).toEqual([
      'status: required',
      'body: checked',
    ]);
    expect(validateRoleEnvelope({ status: 42 }, STATUSES, (_data, errors) => errors.push('body: checked'))).toEqual([
      'status: expected string',
      'body: checked',
    ]);
    expect(validateRoleEnvelope({ status: 'bogus' }, STATUSES, (_data, errors) => errors.push('body: checked'))).toEqual([
      'status: invalid enum value "bogus" (expected complete|error|partial)',
      'body: checked',
    ]);
    expect(validateRoleEnvelope({ status: 'complete' }, STATUSES, (_data, errors) => errors.push('body: checked'))).toEqual([
      'body: checked',
    ]);
  });

  test('on partial, validates partial_result and skips checkBody by default', () => {
    let called = false;
    expect(
      validateRoleEnvelope(validPartial, STATUSES, () => {
        called = true;
      }),
    ).toEqual([]);
    expect(called).toBe(false);

    const invalid = validateRoleEnvelope({ status: 'partial' }, STATUSES, () => {
      called = true;
    });
    expect(invalid).toEqual(['phase_reached: required', 'partial_result: required']);
    expect(called).toBe(false);
  });

  test('on partial with runBodyOnPartial: true, runs checkBody after validatePartialResult in order', () => {
    const errors = validateRoleEnvelope(
      { status: 'partial' },
      STATUSES,
      (_data, errs) => errs.push('optional: checked'),
      { runBodyOnPartial: true },
    );
    expect(errors).toEqual(['phase_reached: required', 'partial_result: required', 'optional: checked']);
  });
});
