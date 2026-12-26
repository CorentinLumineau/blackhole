import { describe, expect, test } from 'bun:test';
import { buildParallelWork, parallelRows, type ParallelInput } from './parallel-rows.ts';
import type { QueueIssue } from './types.ts';

const none: ParallelInput = { scale: null, slots: [], slotsError: null, lane: null };
const rows = (issues: Record<string, QueueIssue>, over: Partial<ParallelInput> = {}) => parallelRows(buildParallelWork({ issues }, { ...none, ...over }));
const dispatch = { receipt_id: 'r', role: 'implementer', step: 'implement', at: 't' } as QueueIssue['dispatch'];

describe('parallel work rows', () => {
  test('say so when nothing is recorded or nothing was read', () => {
    expect(rows({})).toEqual({ 'Parallel workers': '0 running · no wave logged yet', 'Worker slots': 'none held in the shared pool', Lanes: 'this lane: default · no other lane holds work here' });
    expect(new Set(Object.values(parallelRows(null)))).toEqual(new Set(['not read']));
  });

  test('count the workers that run now and give the reason of the last wave', () => {
    const scale = { target: 5, live: 1, direction: 'up' as const, limited_by: 'memory' as const, reason: '3 to 5: limited by memory (5859 MB available)', at: '2026-12-23T08:00:00.000Z' };
    const issues = { '1': { status: 'in-flight', dispatch }, '2': { status: 'merged', dispatch }, '3': { status: 'ready' } } as Record<string, QueueIssue>;
    expect(rows(issues, { scale })['Parallel workers']).toBe('1 running · last wave aimed at 5 · 3 to 5: limited by memory (5859 MB available) · 2026-12-23 08:00 UTC');
  });

  test('list the slots of each account on each host, or why they could not be read', () => {
    const slots = [{ account: 'ab12', host: 'this host', held: 3, sessions: 2, lapsed: 0 }, { account: 'codex', host: 'this host', held: 1, sessions: 1, lapsed: 1 }];
    expect(rows({}, { slots })['Worker slots']).toBe('account ab12 on this host: 3 held by 2 sessions · account codex on this host: 1 held by 1 session, 1 lapsed');
    expect(rows({}, { slotsError: 'EACCES' })['Worker slots']).toBe('unreadable (EACCES)');
  });

  test('name the issues other lanes and sessions hold, open ones only', () => {
    const by = (notes: string, status = 'blocked') => ({ status, notes }) as QueueIssue;
    const issues = {
      ...Object.fromEntries([9, 2, 3, 4, 5, 6].map((n) => [n, by('another lane: codex@1a2b3c4d')])),
      '7': by('another session: sess_x'), '8': by('another lane: in-progress:cursor'), '10': by('another lane: codex@1a2b3c4d', 'merged'), '11': by('open PR: #4'),
    };
    expect(rows(issues, { lane: 'claude' }).Lanes).toBe('this lane: claude · codex@1a2b3c4d holds #2, #3, #4, #5, #6 +1 more · cursor holds #8 · session sess_x holds #7');
  });

  test('ignore cross-repo keys for foreign holds and running worker counts', () => {
    const issues = {
      'other-repo#1168': { status: 'blocked', notes: 'another lane: codex@1a2b3c4d' },
      'other-repo#1169': { status: 'blocked', notes: 'another session: sess_x' },
      'other-repo#1170': { status: 'in-flight', dispatch },
    } as Record<string, QueueIssue>;
    const work = buildParallelWork({ issues }, { ...none, lane: 'claude' });
    expect(work.running).toBe(0);
    expect(work.others).toEqual([]);
    expect(JSON.parse(JSON.stringify(work)).others).toEqual([]);
    expect(parallelRows(work).Lanes).toBe('this lane: claude · no other lane holds work here');
    expect(parallelRows(work)['Parallel workers']).toBe('0 running · no wave logged yet');

    const mixed = {
      ...issues,
      '42': { status: 'blocked', notes: 'another lane: codex@1a2b3c4d' },
      '43': { status: 'in-flight', dispatch },
    } as Record<string, QueueIssue>;
    const mixedWork = buildParallelWork({ issues: mixed }, { ...none, lane: 'claude' });
    expect(mixedWork.running).toBe(1);
    expect(mixedWork.others).toEqual([{ name: 'codex@1a2b3c4d', issues: [42] }]);
    expect(parallelRows(mixedWork).Lanes).toBe('this lane: claude · codex@1a2b3c4d holds #42');
    expect(parallelRows(mixedWork)['Parallel workers']).toBe('1 running · no wave logged yet');
  });
});
