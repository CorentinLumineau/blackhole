import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ForgeIssue } from './lib/forge-adapter/types.ts';
import { syncQueue } from './lib/forge-sync.ts';
import { planWave, type WaveInput } from './lib/pareto-order.ts';

// The queue entries `epic-orchestration.md` § 2 writes for a split, taken from its text and run through the sync and the planner.
const split = /^## 2\. .*?(?=^## 3\. )/ms.exec(readFileSync(join(import.meta.dir, '../src/references/epic-orchestration.md'), 'utf8'))![0];
const entryOf = (line: RegExp) => {
  const text = split.split('\n').find((l) => line.test(l));
  // What the sync writes for an issue the playbook says nothing about.
  if (text === undefined) return { status: 'ready', phase: 'handle', notes: null };
  const field = (name: string) => new RegExp(`\`${name}: ([^\`]+)\``).exec(text)?.[1];
  return { status: field('status'), phase: field('phase'), notes: field('notes')?.replace('#A, #B, #C', '#11, #12') ?? null };
};
const parent = entryOf(/^- Parent issue:/);
const child = entryOf(/hold each child/);

const pareto = { gain: 8, effort: 2, priority: 72 };
const queue = (children: object) => ({
  issues: {
    '10': { title: 'epic', pareto, route: {}, pr: null, ...parent },
    '11': { title: 'a', pareto, route: {}, pr: null, epic_parent: 10, touch_paths: ['src/a.ts'], ...children },
    '12': { title: 'b', pareto, route: {}, pr: null, epic_parent: 10, touch_paths: ['src/b.ts'], ...children },
  },
});
const forge = (closed: number[] = []): ForgeIssue[] =>
  [10, 11, 12].map((number) => ({ number, title: `t${number}`, body: 'Pareto: gain=8 effort=2 priority=72', labels: [], milestone: null, authorAssociation: 'OWNER', state: closed.includes(number) ? 'CLOSED' : 'OPEN' }));
const offered = (q: object, closed: number[] = []) => {
  const synced = syncQueue({ queue: q as never, issues: forge(closed), prs: [], scope: {}, config: {}, now: '2026-12-01T00:00:00Z' }).queue.issues;
  return planWave({ campaigns: [{ repo: 'r', issues: synced }], parallelMax: 4 } as unknown as WaveInput).units.map((u) => u.issue);
};

describe('an epic split waits for its sign-off', () => {
  test('before it, neither the parent nor a child is offered', () => {
    expect(offered(queue(child))).toEqual([]);
    expect(parent.notes).toBe('tracking issue: children #11, #12');
  });

  test('after it, the children are offered and the parent never is', () => {
    const approved = queue({ status: 'ready', phase: 'handle', notes: null });
    expect(offered(approved)).toEqual([11, 12]);
    expect(offered(approved, [11])).toEqual([12]);
    expect(offered(approved, [11, 12])).toEqual([]);
  });
});
