import { describe, expect, test } from 'bun:test';
import {
  clearPhase,
  formatStateMarker,
  isPhaseLabel,
  PHASE_LABEL_SPECS,
  PHASE_LABELS,
  phaseLabelFor,
  setPhase,
  STATE_MARKER_PREFIX,
  upsertStateCommentWithOps,
  type PhaseOps,
  type PhaseTarget,
} from './phase.ts';

function makeOps(initial: string[], opts: { failRemove?: string } = {}) {
  const labels = new Set(initial);
  const calls: string[] = [];
  const ops: PhaseOps = {
    readLabels: async (t: PhaseTarget) => {
      calls.push(`read:${t.type}:${t.number}`);
      return [...labels];
    },
    ensureLabel: async (label, spec) => {
      calls.push(`ensure:${label}:${spec.color}`);
    },
    labelAdd: async (t, label) => {
      calls.push(`add:${t.type}:${t.number}:${label}`);
      labels.add(label);
    },
    labelRemove: async (t, label) => {
      calls.push(`remove:${t.type}:${t.number}:${label}`);
      if (opts.failRemove === label) throw new Error(`remove failed for ${label}`);
      labels.delete(label);
    },
  };
  return { ops, labels, calls };
}

describe('phase label constants', () => {
  test('declares the 5 mutually exclusive phase labels and purple colour ramp', () => {
    expect(PHASE_LABELS).toEqual([
      'phase:handle',
      'phase:plan',
      'phase:implement',
      'phase:review',
      'phase:loop',
    ]);
    expect(PHASE_LABEL_SPECS['phase:handle'].color).toBe('E4D9FC');
    expect(PHASE_LABEL_SPECS['phase:loop'].color).toBe('5A2DB8');
    expect(phaseLabelFor('implement')).toBe('phase:implement');
    expect(isPhaseLabel('phase:review')).toBe(true);
    expect(isPhaseLabel('in-progress:antigravity')).toBe(false);
    expect(isPhaseLabel('ready')).toBe(false);
  });
});

describe('setPhase', () => {
  test('adds the new phase label before removing old phase:* labels (never phase-less)', async () => {
    const { ops, labels, calls } = makeOps(['ready', 'in-progress:antigravity', 'phase:handle']);
    const res = await setPhase(ops, { type: 'issue', number: 1778 }, 'plan');

    expect(res).toEqual({
      verdict: 'UPDATED',
      phase: 'plan',
      label: 'phase:plan',
      added: true,
      removed: ['phase:handle'],
      removeErrors: [],
    });
    expect(calls).toEqual([
      'read:issue:1778',
      'ensure:phase:plan:C8B2F7',
      'add:issue:1778:phase:plan',
      'remove:issue:1778:phase:handle',
    ]);
    expect([...labels].sort()).toEqual(['in-progress:antigravity', 'phase:plan', 'ready']);
  });

  test('is an idempotent no-op with zero write calls when target phase is already sole phase label', async () => {
    const { ops, calls } = makeOps(['ready', 'phase:implement']);
    const res = await setPhase(ops, { type: 'pr', number: 1808 }, 'implement');

    expect(res).toEqual({
      verdict: 'UNCHANGED',
      phase: 'implement',
      label: 'phase:implement',
      added: false,
      removed: [],
      removeErrors: [],
    });
    expect(calls).toEqual(['read:pr:1808']);
  });

  test('handles loop-back from review/loop to implement and back to review', async () => {
    const { ops, labels } = makeOps(['phase:review']);
    await setPhase(ops, { type: 'issue', number: 42 }, 'loop');
    expect([...labels]).toEqual(['phase:loop']);

    await setPhase(ops, { type: 'issue', number: 42 }, 'implement');
    expect([...labels]).toEqual(['phase:implement']);

    await setPhase(ops, { type: 'issue', number: 42 }, 'review');
    expect([...labels]).toEqual(['phase:review']);
  });

  test('leaves the new phase label present if removing the old label fails (never phase-less)', async () => {
    const { ops, labels } = makeOps(['phase:handle'], { failRemove: 'phase:handle' });
    const res = await setPhase(ops, { type: 'issue', number: 7 }, 'plan');

    expect(res.verdict).toBe('PARTIAL');
    expect(res.added).toBe(true);
    expect(res.removeErrors).toHaveLength(1);
    expect(res.removeErrors[0]).toContain('phase:handle');
    expect(labels.has('phase:plan')).toBe(true);
    expect(labels.has('phase:handle')).toBe(true);
  });
});

describe('clearPhase', () => {
  test('removes all phase:* labels and leaves non-phase labels untouched', async () => {
    const { ops, labels, calls } = makeOps(['ready', 'in-progress:claude', 'phase:review', 'phase:loop']);
    const res = await clearPhase(ops, { type: 'issue', number: 10 });

    expect(res).toEqual({ verdict: 'CLEARED', removed: ['phase:review', 'phase:loop'], removeErrors: [] });
    expect([...labels].sort()).toEqual(['in-progress:claude', 'ready']);
    expect(calls).toEqual([
      'read:issue:10',
      'remove:issue:10:phase:review',
      'remove:issue:10:phase:loop',
    ]);
  });

  test('performs zero writes when no phase:* labels exist', async () => {
    const { ops, calls } = makeOps(['ready']);
    const res = await clearPhase(ops, { type: 'pr', number: 99 });

    expect(res).toEqual({ verdict: 'UNCHANGED', removed: [], removeErrors: [] });
    expect(calls).toEqual(['read:pr:99']);
  });
});

describe('wave state comment marker', () => {
  test('creates comment once then edits it in place without appending duplicates', async () => {
    const comments: Array<{ id: number; body: string }> = [];
    const ops = {
      listComments: async () => [...comments],
      createComment: async (body: string) => {
        comments.push({ id: 101, body });
      },
      updateComment: async (id: number, body: string) => {
        const target = comments.find((c) => c.id === id);
        if (target) target.body = body;
      },
    };

    const m1 = formatStateMarker({ wave: 3, run: 'run-1', phase: 'plan', lane: 'antigravity', at: '2026-12-02T12:00:00Z' });
    expect(m1).toBe('<!-- blackhole:state wave=3 run=run-1 phase=plan lane=antigravity at=2026-12-02T12:00:00Z -->');

    expect(await upsertStateCommentWithOps(ops, STATE_MARKER_PREFIX, `Status\n\n${m1}`)).toBe('created');
    expect(comments).toHaveLength(1);

    const m2 = formatStateMarker({ wave: 3, run: 'run-1', phase: 'implement', lane: 'antigravity', at: '2026-12-02T12:05:00Z' });
    expect(await upsertStateCommentWithOps(ops, STATE_MARKER_PREFIX, `Status\n\n${m2}`)).toBe('updated');
    expect(comments).toHaveLength(1);
    expect(comments[0]?.body).toContain('phase=implement');
  });

  test('a reply that quotes the state comment is left alone', async () => {
    const marker = formatStateMarker({ wave: 3, run: 'run-1', phase: 'plan', lane: 'antigravity', at: '2026-12-02T12:00:00Z' });
    const comments = [
      { id: 1, body: `Status\n\n${marker}` },
      { id: 2, body: `> Status\n>\n> ${marker}\n\nPlease keep the old flag too.` },
    ];
    const updated: number[] = [];
    const ops = {
      listComments: async () => comments,
      createComment: async () => {},
      updateComment: async (id: number) => void updated.push(id),
    };
    expect(await upsertStateCommentWithOps(ops, STATE_MARKER_PREFIX, 'next')).toBe('updated');
    expect(updated).toEqual([1]);
  });
});
