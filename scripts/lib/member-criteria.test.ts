import { describe, expect, test } from 'bun:test';
import { auditMemberCriteria, extractSection, parseMemberCriteria, type CriterionRow } from './member-criteria.ts';

const row = (issue: number, criterion: string, verdict: CriterionRow['verdict'] = 'PASS'): CriterionRow => ({
  issue,
  criterion,
  check: 'c',
  result: 'r',
  verdict,
});

const PLAN = [
  '## Objective',
  'text',
  '## Member Criteria',
  '### #1',
  '- AC1: first',
  '- AC2: second',
  '### #2',
  '- AC1: only',
  '## Task Breakdown',
  '- AC9: not a member criterion',
].join('\n');

describe('parseMemberCriteria', () => {
  test('lists criterion ids per member and stops at the next section', () => {
    expect(parseMemberCriteria(PLAN)).toEqual({ 1: ['AC1', 'AC2'], 2: ['AC1'] });
  });

  test('a plan without the section yields null', () => {
    expect(parseMemberCriteria('## Objective\ntext\n')).toBeNull();
  });

  test('a member block with no AC bullet is an empty list', () => {
    expect(parseMemberCriteria('## Member Criteria\n### #3\nprose only\n')).toEqual({ 3: [] });
  });
});

describe('extractSection', () => {
  test('a missing heading returns an empty string', () => {
    expect(extractSection('## A\nx\n', 'B')).toBe('');
  });
});

describe('auditMemberCriteria', () => {
  test('a member with no rows is a no-verdicts gap', () => {
    expect(auditMemberCriteria({ members: [1, 2], criteria: [row(1, 'AC1')] })).toEqual([
      { issue: 2, reason: 'no-verdicts' },
    ]);
  });

  test('all members covered with PASS and N/A is clean', () => {
    const criteria = [row(1, 'AC1'), row(2, 'AC1', 'N/A')];
    expect(auditMemberCriteria({ members: [1, 2], criteria })).toEqual([]);
  });

  test('a FAIL row is an unmet gap naming the criterion', () => {
    const criteria = [row(1, 'AC1'), row(2, 'AC1: broken', 'FAIL')];
    expect(auditMemberCriteria({ members: [1, 2], criteria })).toEqual([
      { issue: 2, reason: 'unmet', criterion: 'AC1: broken' },
    ]);
  });

  test('a plan-listed criterion without a row is a missing-criterion gap; AC1 does not satisfy AC10', () => {
    const criteria = [row(1, 'AC1'), row(2, 'AC1: x'), row(2, 'AC10: y')];
    const expected = { 1: ['AC1'], 2: ['AC1', 'AC2', 'AC10'] };
    expect(auditMemberCriteria({ members: [1, 2], criteria, expected })).toEqual([
      { issue: 2, reason: 'missing-criterion', criterion: 'AC2' },
    ]);
  });

  test('fewer than two members is inert', () => {
    expect(auditMemberCriteria({ members: [1], criteria: [] })).toEqual([]);
    expect(auditMemberCriteria({ members: [1, 1], criteria: [] })).toEqual([]);
    expect(auditMemberCriteria({ members: [], criteria: [] })).toEqual([]);
  });

  test('a row for a non-member issue is ignored', () => {
    const criteria = [row(1, 'AC1'), row(2, 'AC1'), row(99, 'AC1', 'FAIL')];
    expect(auditMemberCriteria({ members: [1, 2], criteria })).toEqual([]);
  });
});
