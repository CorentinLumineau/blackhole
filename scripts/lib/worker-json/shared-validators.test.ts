import { describe, expect, test } from 'bun:test';
import { validateFinding, validatePartialResult } from './shared-validators.ts';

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
