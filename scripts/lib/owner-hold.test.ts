import { describe, expect, test } from 'bun:test';
import { applyAnsweredHolds } from './owner-hold.ts';
import type { OwnerDecision, QueueIssue } from './campaign-status/types.ts';

const hold = (refs: number[], extra: Partial<OwnerDecision> = {}): OwnerDecision => ({
  date: '2026-12-18',
  text: 'PD-53 answered',
  id: 'PD-53',
  answer: 'Hold until the owner returns',
  refs,
  ...extra,
});
const ready = (extra: Partial<QueueIssue> = {}): QueueIssue => ({ status: 'ready', notes: 'auto-sync ingest', ...extra });

describe('applyAnsweredHolds', () => {
  test('a hold ref matching an entry key appends the hold note', () => {
    const out = applyAnsweredHolds({ '2427': ready() }, [hold([2427])]);
    expect(out['2427'].notes).toBe('auto-sync ingest; awaiting-user: PD-53 hold');
  });

  test('a ref that is only an entry pr holds the entry keyed by another number', () => {
    const out = applyAnsweredHolds({ '2454': ready({ pr: 2470 }), '2469': ready({ pr: 2471 }) }, [hold([2470, 2471])]);
    expect(out['2454'].notes).toContain('awaiting-user: PD-53 hold');
    expect(out['2469'].notes).toContain('awaiting-user: PD-53 hold');
  });

  test('a later non-hold decision on the same ref releases it', () => {
    const issues = { '2427': ready() };
    const out = applyAnsweredHolds(issues, [hold([2427]), hold([2427], { id: 'PD-60', answer: 'Proceed' })]);
    expect(out['2427']).toBe(issues['2427']);
  });

  test('a done entry is never overlaid', () => {
    const issues = { '2427': ready({ status: 'merged' }) };
    expect(applyAnsweredHolds(issues, [hold([2427])])['2427']).toBe(issues['2427']);
  });

  test('existing notes stay first so anchored patterns keep matching', () => {
    const out = applyAnsweredHolds({ '5': ready({ notes: 'another lane: bot' }) }, [hold([5])]);
    expect(out['5'].notes).toMatch(/^another lane: /);
    expect(out['5'].notes).toContain('awaiting-user: PD-53 hold');
  });

  test('empty notes yield only the hold note', () => {
    const out = applyAnsweredHolds({ '5': { status: 'ready' } }, [hold([5])]);
    expect(out['5'].notes).toBe('awaiting-user: PD-53 hold');
  });

  test('an answer not starting with hold, or no answer, creates nothing', () => {
    const issues = { '5': ready() };
    expect(applyAnsweredHolds(issues, [hold([5], { answer: 'Do not hold this' })])['5']).toBe(issues['5']);
    expect(applyAnsweredHolds(issues, [hold([5], { answer: undefined })])['5']).toBe(issues['5']);
    expect(applyAnsweredHolds(issues, [{ date: '2026-12-18', text: 'free text', refs: [5] }])['5']).toBe(issues['5']);
  });

  test('a ref matching no entry is ignored', () => {
    const issues = { '5': ready() };
    expect(applyAnsweredHolds(issues, [hold([999])])['5']).toBe(issues['5']);
  });

  test('inputs are not mutated and unheld entries are returned as-is', () => {
    const held = ready();
    const other = ready();
    const issues = { '1': held, '2': other };
    const out = applyAnsweredHolds(issues, [hold([1])]);
    expect(out).not.toBe(issues);
    expect(held.notes).toBe('auto-sync ingest');
    expect(out['1']).not.toBe(held);
    expect(out['2']).toBe(other);
  });
});
