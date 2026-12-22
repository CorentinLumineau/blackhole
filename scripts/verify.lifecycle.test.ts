import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { checkLiveQueue, invalidStates, runChecks, undeclaredArrows, undeclaredWrites } from './checks/lifecycle.check.ts';
import { withTempDir } from './lib/test-fixtures.ts';

test('this checkout passes both lifecycle checks', () => {
  expect(runChecks().map(({ id, ok, detail }) => ({ id, ok, detail }))).toEqual([
    { id: 'V-LIFECYCLE-01', ok: true, detail: undefined },
    { id: 'V-LIFECYCLE-02', ok: true, detail: undefined },
  ]);
});

describe('undeclaredArrows', () => {
  test('reports a move no machine declares, with or without code quotes, each link of a chain', () => {
    expect(undeclaredArrows('set `merged` → `ready`, or blocked -> in-flight')).toEqual(['merged -> ready', 'blocked -> in-flight']);
    expect(undeclaredArrows('handle → plan → done → plan')).toEqual(['done -> plan']);
  });

  test('leaves declared moves, words of no machine and longer words alone', () => {
    expect(undeclaredArrows('blocked → ready → in-flight → merged; review → implement; Plan → Loop; blocked → pending; un-ready -> merged-by')).toEqual([]);
  });
});

describe('undeclaredWrites', () => {
  test('reports an unknown status spread into a queue entry, only in a module that works on them', () => {
    const write = "const next = { ...entry, notes: null, status: 'reviewing' };";
    expect(undeclaredWrites(`import type { QueueIssue } from 'x';\n${write}`)).toEqual(['reviewing']);
    expect(undeclaredWrites(write)).toEqual([]);
    expect(undeclaredWrites("type A = QueueIssue; const n = { ...entry, status: 'ready' };")).toEqual([]);
  });
});

describe('invalidStates', () => {
  test('names each entry with an unknown state or a phase that contradicts its status', () => {
    const queue = {
      issues: { '1': { status: 'ready', phase: 'handle' }, '2': { status: 'doing' }, '3': { status: 'in-flight', phase: 'done' }, '4': { status: 'blocked', phase: 'done' } },
      initiatives: { I: { status: 'active', milestones: [{ id: 'M1', status: 'open' }] } },
    };
    expect(invalidStates(queue)).toEqual(['#2 issue "doing"', '#3 is in-flight in phase done', 'I/M1 milestone "open"']);
  });

  test('a live queue with one fails the check; no queue passes it', () => {
    withTempDir('lifecycle-check', (dir) => {
      const file = path.join(dir, 'queue.json');
      expect(checkLiveQueue(file).ok).toBe(true);
      fs.writeFileSync(file, JSON.stringify({ issues: { '2': { status: 'doing' } } }));
      expect(checkLiveQueue(file)).toEqual({ id: 'V-LIFECYCLE-02', ok: false, detail: 'invalid state in queue.json: #2 issue "doing"' });
    });
  });
});
