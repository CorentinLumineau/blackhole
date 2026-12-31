import { describe, expect, test } from 'bun:test';
import type { OwnerDecision } from './campaign-status/types.ts';
import { instructionOn } from './hold-rulings.ts';

const row = (text: string, refs?: number[], extra: Partial<OwnerDecision> = {}): OwnerDecision => ({ date: '2026-12-30', text, ...(refs ? { refs } : {}), ...extra });

describe('instructionOn', () => {
  const leave = row('Leave issue 1 until the new host is up', [1]);

  test('returns the plain row that names the issue, or only its pull request', () => {
    expect(instructionOn([leave], [1])).toBe(leave);
    const onPr = row('Do not touch PR 9 this week', [9]);
    expect(instructionOn([onPr], [1, 9])).toBe(onPr);
  });

  test.each<[string, OwnerDecision]>([
    ['the answer of a resolved question', row('PD-3 answered', [1], { id: 'PD-3', answer: 'Approve' })],
    ['a pull request card', row('Merge PR #9? → Approve', [1])],
    ['a recommendation the agent took itself', row('Split it? → Yes (resolve: recommended)', [1])],
    ['a row without refs', row('Leave issue 1 for now')],
    ['a row on another issue', row('Leave issue 2 for now', [2])],
    ['a hold', row('PD-4 answered', [1], { id: 'PD-4', answer: 'Hold' })],
  ])('%s is no instruction', (_name, decision) => {
    expect(instructionOn([decision], [1])).toBeUndefined();
  });

  test('a later answer on the same issue ends the instruction', () => {
    expect(instructionOn([leave, row('Merge PR #9? → Approve', [1])], [1])).toBeUndefined();
    expect(instructionOn([leave, row('PD-3 answered', [1], { answer: 'Go ahead' })], [1])).toBeUndefined();
  });

  test('a later hold releases nothing, so the instruction stands', () => {
    expect(instructionOn([leave, row('Merge PR #9? → Hold', [1])], [1])).toBe(leave);
  });

  test('of two instructions the later one counts', () => {
    const later = row('Leave issue 1 to the next campaign', [1], { date: '2026-12-31' });
    expect(instructionOn([leave, later], [1])).toBe(later);
  });

  test('a gate answer recorded in plain form cannot be told apart from an instruction', () => {
    const gate = row('Split approved', [1]);
    expect(instructionOn([gate], [1])).toBe(gate);
  });
});
