import { describe, expect, test } from 'bun:test';
import { edgesFrom, isDeclaredEdge, MACHINES, queueRefusals, statesOf, terminalOf, type MachineName } from './lifecycle.ts';

const names = Object.keys(MACHINES) as MachineName[];

describe('every declared machine', () => {
  test('has all seven entities, four of them stored', () => {
    expect(names).toEqual(['issue', 'phase', 'milestone', 'initiative', 'pull_request', 'claim', 'session']);
    expect(names.filter((n) => MACHINES[n].stored)).toEqual(['issue', 'phase', 'milestone', 'initiative']);
  });

  test.each(names)('%s joins declared states, once per edge, with a trigger, a guard and an actor', (name) => {
    const m = MACHINES[name];
    const states = statesOf(name);
    expect(new Set(states).size).toBe(states.length);
    for (const s of [...m.initial, ...m.terminal]) expect(states).toContain(s);
    for (const e of m.edges) {
      expect(states).toContain(e.from);
      expect(states).toContain(e.to);
      expect(e.trigger).not.toBe('');
      expect(e.guard).not.toBe('');
      expect(e.by.length).toBeGreaterThan(0);
    }
    expect(new Set(m.edges.map((e) => `${e.from}>${e.to}`)).size).toBe(m.edges.length);
  });

  test.each(names)('%s reaches every state from an initial one', (name) => {
    const seen = new Set(MACHINES[name].initial);
    for (let grew = true; grew; ) {
      grew = false;
      for (const e of MACHINES[name].edges) {
        if (seen.has(e.from) && !seen.has(e.to)) {
          seen.add(e.to);
          grew = true;
        }
      }
    }
    expect([...seen].sort()).toEqual([...statesOf(name)].sort());
  });

  test.each(names)('%s leaves no terminal state and strands no other one', (name) => {
    for (const s of statesOf(name)) {
      const out = edgesFrom(name, s).filter((to) => to !== s);
      if (terminalOf(name).includes(s)) expect(out).toEqual([]);
      else expect(out.length).toBeGreaterThan(0);
    }
  });
});

test('a finished issue has no way back and a blocked one must be ready before it flies', () => {
  expect(isDeclaredEdge('issue', 'merged', 'ready')).toBe(false);
  expect(isDeclaredEdge('issue', 'blocked', 'in-flight')).toBe(false);
  expect(isDeclaredEdge('issue', 'in-flight', 'ready')).toBe(true);
  expect(isDeclaredEdge('milestone', 'in-flight', 'pending')).toBe(true);
});

const entry = (status: string, phase = 'implement') => ({ status, phase });
const queue = (issues: Record<string, unknown>, initiatives?: unknown) => ({ issues, ...(initiatives ? { initiatives } : {}) });
const reasons = (before: unknown, after: unknown): string[] => queueRefusals(before, after).map((r) => r.reason);

describe('queueRefusals', () => {
  test('refuses an undeclared issue edge and names the allowed ones', () => {
    const [r, ...rest] = queueRefusals(queue({ '7': entry('merged', 'done') }), queue({ '7': entry('ready', 'handle') }));
    expect(rest).toEqual([]);
    expect(r).toMatchObject({ machine: 'issue', id: '#7', from: 'merged', to: 'ready', issues: [7] });
    expect(r.reason).toContain('merged is final');
  });

  test('tells a write that skips a step which step is missing', () => {
    expect(reasons(queue({ '7': entry('blocked') }), queue({ '7': entry('in-flight') }))).toEqual([
      'queue entry #7: status blocked cannot become in-flight (allowed: ready, merged, closed). Write ready first, then in-flight',
    ]);
  });

  test('accepts an unchanged entry, a new one, a removed one and a declared move', () => {
    const before = queue({ '1': entry('merged', 'done'), '2': entry('ready'), '3': entry('ready') });
    const after = queue({ '1': entry('merged', 'done'), '2': entry('in-flight'), '4': entry('merged', 'done') });
    expect(reasons(before, after)).toEqual([]);
  });

  test('accepts a legacy value on the live side, which migration maps', () => {
    expect(reasons(queue({ '7': { status: 'in-review', phase: 'loop' } }), queue({ '7': entry('in-flight', 'review') }))).toEqual([]);
    expect(reasons(queue({ '7': {} }), queue({ '7': entry('merged', 'done') }))).toEqual([]);
  });

  test('keeps a finished entry in phase done, and lets a wrongly finished one be repaired', () => {
    expect(reasons(queue({ '7': entry('merged', 'done') }), queue({ '7': entry('merged', 'review') }))).toEqual([
      'queue entry #7: phase done cannot become review: done is final',
    ]);
    expect(reasons(queue({ '7': entry('ready', 'done') }), queue({ '7': entry('ready', 'handle') }))).toEqual([]);
  });

  test('refuses phase done on work that is still ready or in flight, but not on a split parent', () => {
    expect(reasons(queue({ '7': entry('ready') }), queue({ '7': entry('ready', 'done') }))).toEqual([
      'queue entry #7: phase done needs a finished or blocked entry, but its status is ready',
    ]);
    expect(reasons(queue({ '7': entry('ready') }), queue({ '7': entry('blocked', 'done') }))).toEqual([]);
    expect(reasons(queue({ '7': entry('ready', 'done') }), queue({ '7': { ...entry('ready', 'done'), title: 'x' } }))).toEqual([]);
  });

  test('a split parent cannot be released in phase done, and a finished status cannot be removed', () => {
    expect(reasons(queue({ '7': entry('blocked', 'done') }), queue({ '7': entry('ready', 'done') }))).toEqual([
      'queue entry #7: phase done needs a finished or blocked entry, but its status is ready',
    ]);
    expect(reasons(queue({ '7': entry('blocked', 'done') }), queue({ '7': entry('ready', 'handle') }))).toEqual([]);
    expect(reasons(queue({ '7': entry('merged', 'done') }), queue({ '7': { phase: 'done' } }))).toEqual(['queue entry #7: status merged is final and cannot be removed']);
  });

  const initiative = (status: string, milestones: Array<[string, string]>) => ({ I: { status, milestones: milestones.map(([id, s]) => ({ id, status: s, issues: [1] })) } });

  test('refuses an undeclared milestone and initiative edge', () => {
    const before = queue({}, initiative('proposed', [['M1', 'merged'], ['M2', 'in-flight']]));
    const after = queue({}, initiative('paused', [['M1', 'pending'], ['M2', 'pending']]));
    expect(queueRefusals(before, after).map((r) => [r.machine, r.id, r.from, r.to])).toEqual([
      ['initiative', 'I', 'proposed', 'paused'],
      ['milestone', 'I/M1', 'merged', 'pending'],
    ]);
  });

  test('reads a queue without either section', () => {
    expect(reasons(null, queue({ '7': entry('ready') }))).toEqual([]);
    expect(reasons({}, {})).toEqual([]);
  });
});
