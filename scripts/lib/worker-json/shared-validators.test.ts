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
