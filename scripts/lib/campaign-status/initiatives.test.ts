import { describe, expect, test } from 'bun:test';
import { buildStatusReport } from './report.ts';
import { buildInitiativeReport } from './initiatives.ts';
import type { QueueJson } from './types.ts';

const queue: QueueJson = {
  issues: {
    '3': { status: 'merged', initiative: 'a', milestone_id: 'M1' },
    '4': { status: 'ready', initiative: 'a', milestone_id: 'M1' },
    '5': { status: 'closed' },
    '6': { status: 'in-flight' },
  },
  initiatives: {
    a: {
      topic: 'burn down',
      status: 'active',
      milestones: [
        { id: 'M1', issues: [3, 4, 5, 99], status: 'in-flight', pr: 12, dropped: [{ issue: 5, reason: 'closed', at: 'T' }] },
        { id: 'M2', issues: [6], status: 'pending', depends_on: ['M1'] },
        { id: 'M0', issues: [], status: 'merged' },
      ],
    },
  },
};

describe('buildInitiativeReport', () => {
  test('reports each milestone with merged, open, dropped and blocked_by counts from the queue', () => {
    expect(buildInitiativeReport(queue)).toEqual([
      {
        id: 'a',
        topic: 'burn down',
        status: 'active',
        milestones: [
          { id: 'M1', status: 'in-flight', pr: 12, issues: 4, merged: 2, open: 2, dropped: [{ issue: 5, reason: 'closed', at: 'T' }], blocked_by: [] },
          { id: 'M2', status: 'pending', pr: null, issues: 1, merged: 0, open: 1, dropped: [], blocked_by: ['M1'] },
          { id: 'M0', status: 'merged', pr: null, issues: 0, merged: 0, open: 0, dropped: [], blocked_by: [] },
        ],
      },
    ]);
  });

  test('a closed parent, and one whose issues are all done, block nothing', () => {
    const milestones = [{ id: 'A', issues: [6], status: 'closed' }, { id: 'B', issues: [3], status: 'pending' }, { id: 'C', issues: [4], status: 'pending', depends_on: ['A', 'B'] }];
    const issues = { '3': { status: 'merged' }, '4': { status: 'ready' }, '6': { status: 'ready' } };
    expect(buildInitiativeReport({ issues, initiatives: { a: { topic: 't', status: 'active', milestones } } } as QueueJson)[0].milestones[2].blocked_by).toEqual([]);
  });

  test('says why a paused initiative is paused', () => {
    expect(buildInitiativeReport({ issues: {}, initiatives: { a: { topic: 't', status: 'paused', pause_reason: 'why', milestones: [] } } })[0]).toMatchObject({ status: 'paused', pause_reason: 'why' });
  });

  test('is empty for a queue without an initiatives section', () => {
    expect(buildInitiativeReport({ issues: {} })).toEqual([]);
  });
});

describe('buildStatusReport initiatives key', () => {
  const base = { config: {}, ledger: { findings: [] }, checkpoint: {}, checkpointBody: '', forge: { openIssues: 0, openPrs: 0, ok: true }, paceLine: null, hostNotes: [], generatedAt: '2026-12-11T00:00:00.000Z' };
  test('carries the initiatives, and [] when the queue has none', () => {
    expect(buildStatusReport({ ...base, queue } as never).initiatives[0].milestones[0].merged).toBe(2);
    expect(buildStatusReport({ ...base, queue: { issues: {} } } as never).initiatives).toEqual([]);
  });
});
