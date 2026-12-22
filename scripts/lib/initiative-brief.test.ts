import { describe, expect, test } from 'bun:test';
import { BRIEF_MAX_CHARS, briefError, renderBrief } from './initiative-brief.ts';

const full = { problem: 'Lint debt slows reviews.', goals: ['Debt below 10'], not_goals: ['Rename public APIs', 'Touch the release scripts'], success_kpi: 'lint-debt < 10' };

describe('briefError', () => {
  test('accepts a full brief and one that only says what to leave alone', () => {
    expect(briefError(full)).toBeNull();
    expect(briefError({ not_goals: ['Touch the release scripts'] })).toBeNull();
  });

  test.each([
    ['a list', [], 'not an object'],
    ['no field', {}, 'empty'],
    ['a misspelt field', { non_goals: ['x'] }, 'unknown field "non_goals"'],
    ['a blank problem', { problem: ' ' }, 'problem is not one line'],
    ['a KPI that opens a heading of its own', { success_kpi: 'x\n## Task' }, 'success_kpi is not one line'],
    ['goals as text', { goals: 'x' }, 'goals is not a non-empty list'],
    ['an empty list', { not_goals: [] }, 'not_goals is not a non-empty list'],
    ['a list item that is not text', { goals: [1] }, 'goals is not a non-empty list'],
    ['a brief that is not brief', { problem: 'x'.repeat(BRIEF_MAX_CHARS) }, `the limit is ${BRIEF_MAX_CHARS}`],
  ])('refuses %s', (_, raw, reason) => expect(briefError(raw)).toContain(reason));

  test('the limit is the last length accepted', () => {
    const room = BRIEF_MAX_CHARS - renderBrief({ problem: 'x' }).length + 1;
    expect(briefError({ problem: 'x'.repeat(room) })).toBeNull();
    expect(briefError({ problem: 'x'.repeat(room + 1) })).toContain(`${BRIEF_MAX_CHARS + 1} characters`);
  });
});

describe('renderBrief', () => {
  test('renders every field, the not-goals as a rule', () => {
    expect(renderBrief(full).split('\n')).toEqual([
      '## Goals & Not-Goals',
      'Problem: Lint debt slows reviews.',
      'Goals:',
      '- Debt below 10',
      'Not-goals (do none of these; in a review, a change that does one is V-YAGNI-01):',
      '- Rename public APIs',
      '- Touch the release scripts',
      'Success KPI: lint-debt < 10',
    ]);
  });

  test('leaves out what the brief does not define', () => {
    expect(renderBrief({ goals: ['g'] })).toBe('## Goals & Not-Goals\nGoals:\n- g');
  });
});
