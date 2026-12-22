import { describe, expect, test } from 'bun:test';
import type { QueueJson } from './campaign-status/types.ts';
import { moveEntry } from './lifecycle-move.ts';

const AT = '2026-12-23T08:00:00.000Z';
const stamp = { receipt_id: 'r', role: 'implementer', step: 'implement', at: '2026-12-23T01:00:00.000Z' };
const queue = (): QueueJson =>
  ({
    issues: { '7': { status: 'in-flight', phase: 'implement', pr: 9, worktree: '/w', dispatch: stamp } },
    initiatives: { I: { topic: 't', status: 'active', milestones: [{ id: 'M1', issues: [7], status: 'in-flight' }] } },
  }) as unknown as QueueJson;

describe('moveEntry', () => {
  test('work that leaves in-flight loses its stamp and keeps its phase, pull request and worktree', () => {
    const { queue: next, from, moved } = moveEntry(queue(), { kind: 'issue', issue: 7, to: 'ready' }, AT);
    expect([moved, from]).toEqual(['#7', 'in-flight']);
    expect(next.issues!['7']).toEqual({ status: 'ready', phase: 'implement', pr: 9, worktree: '/w' });
    expect(next.refreshed_at).toBe(AT);
  });

  test('finished work is in phase done, and a note and a phase are written as given', () => {
    expect(moveEntry(queue(), { kind: 'issue', issue: 7, to: 'closed', phase: 'review' }, AT).queue.issues!['7'].phase).toBe('done');
    expect(moveEntry(queue(), { kind: 'issue', issue: 7, to: 'in-flight', phase: 'review', notes: 'n' }, AT).queue.issues!['7']).toMatchObject({ phase: 'review', notes: 'n', dispatch: stamp });
  });

  test('a milestone and an initiative move, a pause keeps its reason and a resume drops it', () => {
    expect(moveEntry(queue(), { kind: 'milestone', initiative: 'I', milestone: 'M1', to: 'pending' }, AT).queue.initiatives!.I.milestones[0].status).toBe('pending');
    const paused = moveEntry(queue(), { kind: 'initiative', initiative: 'I', to: 'paused', reason: 'owner' }, AT).queue;
    expect(paused.initiatives!.I).toMatchObject({ status: 'paused', pause_reason: 'owner' });
    const back = moveEntry(paused, { kind: 'initiative', initiative: 'I', to: 'active' }, AT).queue.initiatives!.I;
    expect(back).toMatchObject({ status: 'active', resumed_at: AT });
    expect(back).not.toHaveProperty('pause_reason');
  });

  test('names what is missing and never changes its input', () => {
    const live = queue();
    moveEntry(live, { kind: 'issue', issue: 7, to: 'ready' }, AT);
    expect(live).toEqual(queue());
    expect(() => moveEntry(live, { kind: 'issue', issue: 8, to: 'ready' }, AT)).toThrow('issue #8 is not in the queue');
    expect(() => moveEntry(live, { kind: 'milestone', initiative: 'I', milestone: 'M9', to: 'pending' }, AT)).toThrow('no milestone M9');
  });
});
