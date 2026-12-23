import { describe, expect, test } from 'bun:test';
import {
  GIT_CAPABLE_REVIEWER_AGENTS,
  findAuthorClosedWithoutRecheck,
  isGitCapableReviewer,
} from './review-independence.ts';
import type { LedgerFinding } from '../promote-review-artifact.ts';

const HEAD = 'abc1234';

const row = (overrides: Partial<LedgerFinding> = {}): LedgerFinding => ({
  id: 'F-00001',
  vcode: 'V-KISS-03',
  severity: 'WARN',
  phase: 'review',
  issue_ref: 6900,
  pr_ref: 6910,
  file: 'src/a.ts',
  line: 3,
  summary: 'issue',
  status: 'intentional',
  ...overrides,
});

describe('isGitCapableReviewer', () => {
  test('accepts the closed set', () => {
    expect(GIT_CAPABLE_REVIEWER_AGENTS).toEqual(['reviewer', 'blackhole:reviewer']);
    expect(isGitCapableReviewer('reviewer')).toBe(true);
    expect(isGitCapableReviewer('blackhole:reviewer')).toBe(true);
  });

  test('refuses a reviewer type outside the set and the empty string', () => {
    expect(isGitCapableReviewer('mercure:x-reviewer')).toBe(false);
    expect(isGitCapableReviewer('')).toBe(false);
    expect(isGitCapableReviewer(undefined)).toBe(false);
  });
});

describe('findAuthorClosedWithoutRecheck', () => {
  const find = (rows: LedgerFinding[]) => findAuthorClosedWithoutRecheck(rows, 6910, HEAD).map((f) => f.id);

  test('flags a WARN row closed by ruling with no recheck (the incident shape)', () => {
    expect(find([row()])).toEqual(['F-00001']);
  });

  test('flags BLOCK rows in each author-ruling status', () => {
    const rows = ['wrong', 'intentional', 'not-worth'].map((status, i) =>
      row({ id: `F-0000${i + 1}`, severity: 'BLOCK', status }),
    );
    expect(find(rows)).toEqual(['F-00001', 'F-00002', 'F-00003']);
  });

  test('clears a row with a closed-set, head-matching, fixed-or-confirming recheck', () => {
    const recheck = [{ verdict: 'fixed' as const, reviewer_agent: 'blackhole:reviewer', head: HEAD }];
    expect(find([row({ recheck })])).toEqual([]);
  });

  test('a recheck by a non-git reviewer type does not clear', () => {
    const recheck = [{ verdict: 'fixed' as const, reviewer_agent: 'mercure:x-reviewer', head: HEAD }];
    expect(find([row({ recheck })])).toEqual(['F-00001']);
  });

  test('a recheck at a stale head does not clear', () => {
    const recheck = [{ verdict: 'fixed' as const, reviewer_agent: 'reviewer', head: 'old0000' }];
    expect(find([row({ recheck })])).toEqual(['F-00001']);
  });

  test('a recheck with no head or no reviewer_agent does not clear', () => {
    expect(find([row({ recheck: [{ verdict: 'fixed', reviewer_agent: 'reviewer' }] })])).toEqual(['F-00001']);
    expect(find([row({ recheck: [{ verdict: 'fixed', head: HEAD }] })])).toEqual(['F-00001']);
  });

  test('a latest not_fixed verdict does not clear', () => {
    const recheck = [{ verdict: 'not_fixed' as const, reviewer_agent: 'reviewer', head: HEAD }];
    expect(find([row({ recheck })])).toEqual(['F-00001']);
  });

  test('#2941 a later not_fixed recheck overrides an earlier fixed one', () => {
    const at = { reviewer_agent: 'reviewer', head: HEAD };
    expect(find([row({ recheck: [{ verdict: 'fixed', ...at }, { verdict: 'not_fixed', ...at }] })])).toEqual(['F-00001']);
  });

  test('ignores INFO rows, other-PR rows and non-ruling statuses', () => {
    expect(
      find([
        row({ severity: 'INFO' }),
        row({ id: 'F-00002', pr_ref: 1 }),
        row({ id: 'F-00003', status: 'fixed-in-pr' }),
        row({ id: 'F-00004', status: 'open' }),
        row({ id: 'F-00005', status: 'deferred' }),
      ]),
    ).toEqual([]);
  });
});

test.each(['CRITICAL', 'HIGH', 'MEDIUM'])('#2959 a %s row closed by ruling needs a recheck', (severity) => {
  expect(findAuthorClosedWithoutRecheck([row({ severity })], 6910, HEAD)).toHaveLength(1);
});
