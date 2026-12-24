import { describe, expect, test } from 'bun:test';
import {
  buildSessionHandoff,
  formatOrchestratorSession,
  ORCHESTRATOR_SESSION_DEFAULTS,
  readOrchestratorSession,
  SESSION_PILOT_REPOS,
  sessionRequestsAffinityGroups,
  sessionSharesWorktree,
  sessionWorktreeIssue,
} from './orchestrator-session.ts';

describe('readOrchestratorSession', () => {
  test('an absent block is single with no declared granularity', () => {
    expect(readOrchestratorSession({})).toEqual(ORCHESTRATOR_SESSION_DEFAULTS);
    expect(readOrchestratorSession({ repo: 'acme/widgets' }).granularity).toBe('single');
  });

  test('pilot repos default to batch until granularity is set', () => {
    for (const repo of SESSION_PILOT_REPOS) {
      const session = readOrchestratorSession({ repo });
      expect(session.granularity).toBe('batch');
      expect(session.declared).toBeNull();
      expect(sessionSharesWorktree(session)).toBe(true);
    }
  });

  test('an explicit single on a pilot repo wins', () => {
    const session = readOrchestratorSession({ repo: 'CorentinLumineau/blackhole', orchestrator_session: { granularity: 'single' } });
    expect(session.granularity).toBe('single');
    expect(session.declared).toBe('single');
    expect(sessionSharesWorktree(session)).toBe(false);
  });

  test('an explicit batch on any repo wins', () => {
    const session = readOrchestratorSession({ repo: 'acme/widgets', orchestrator_session: { granularity: 'batch', slot_minutes: 90 } });
    expect(session).toMatchObject({ granularity: 'batch', declared: 'batch', slot_minutes: 90 });
  });

  test('initiative is first-class and shares a worktree', () => {
    const session = readOrchestratorSession({ orchestrator_session: { granularity: 'initiative' } });
    expect(session.granularity).toBe('initiative');
    expect(sessionSharesWorktree(session)).toBe(true);
    expect(sessionRequestsAffinityGroups(session)).toBe(false);
  });

  test('batch requests affinity groups; single and initiative do not', () => {
    expect(sessionRequestsAffinityGroups(readOrchestratorSession({ orchestrator_session: { granularity: 'batch' } }))).toBe(true);
    expect(sessionRequestsAffinityGroups(readOrchestratorSession({}))).toBe(false);
    expect(sessionRequestsAffinityGroups(readOrchestratorSession({ orchestrator_session: { granularity: 'initiative' } }))).toBe(false);
  });

  test('slot and batch bounds round-trip inside the allowed range', () => {
    const session = readOrchestratorSession({
      orchestrator_session: { granularity: 'batch', slot_minutes: 105, batch_min_issues: 3, batch_max_issues: 6 },
    });
    expect(session.slot_minutes).toBe(105);
    expect(session.batch_min_issues).toBe(3);
    expect(session.batch_max_issues).toBe(6);
  });
});

describe('readOrchestratorSession rejects a bad block with the full key path', () => {
  const cases: Array<[string, unknown, string]> = [
    ['a non-object block', 'batch', 'orchestrator_session: expected an object'],
    ['an unknown key', { extra: 1 }, 'orchestrator_session.extra: unknown key'],
    ['a granularity outside the enum', { granularity: 'wave' }, 'orchestrator_session.granularity: expected "single", "batch" or "initiative"'],
    ['a slot below 90', { slot_minutes: 89 }, 'orchestrator_session.slot_minutes: expected an integer 90–120'],
    ['a slot above 120', { slot_minutes: 121 }, 'orchestrator_session.slot_minutes: expected an integer 90–120'],
    ['a non-integer slot', { slot_minutes: 90.5 }, 'orchestrator_session.slot_minutes: expected an integer 90–120'],
    ['min above max', { batch_min_issues: 6, batch_max_issues: 3 }, 'orchestrator_session.batch_min_issues: must be <= batch_max_issues'],
  ];
  for (const [name, block, needle] of cases) {
    test(name, () => {
      expect(() => readOrchestratorSession({ orchestrator_session: block })).toThrow(needle);
    });
  }
});

describe('sessionWorktreeIssue', () => {
  const batch = readOrchestratorSession({ orchestrator_session: { granularity: 'batch' } });
  const single = readOrchestratorSession({});

  test('single always uses the issue itself', () => {
    expect(sessionWorktreeIssue(single, 12, 3)).toBe(12);
  });

  test('batch/initiative uses the group lead when present', () => {
    expect(sessionWorktreeIssue(batch, 12, 3)).toBe(3);
    expect(sessionWorktreeIssue(batch, 3, undefined)).toBe(3);
  });
});

describe('buildSessionHandoff', () => {
  const session = readOrchestratorSession({ orchestrator_session: { granularity: 'batch', slot_minutes: 90 } });

  test('a slot with time left continues', () => {
    const handoff = buildSessionHandoff({
      session,
      lotLead: 10,
      members: [12, 10, 11],
      startedAt: '2026-12-24T10:00:00.000Z',
      now: '2026-12-24T10:30:00.000Z',
    });
    expect(handoff).toMatchObject({
      granularity: 'batch',
      lot_lead: 10,
      members: [10, 11, 12],
      remaining_minutes: 60,
      worktree_issue: 10,
      next: 'continue',
    });
  });

  test('a spent slot rotates', () => {
    const handoff = buildSessionHandoff({
      session,
      lotLead: 10,
      members: [10],
      startedAt: '2026-12-24T10:00:00.000Z',
      now: '2026-12-24T11:30:00.000Z',
    });
    expect(handoff.next).toBe('rotate');
    expect(handoff.remaining_minutes).toBe(0);
  });
});

describe('formatOrchestratorSession', () => {
  test('names default, pilot and declared origins', () => {
    expect(formatOrchestratorSession(readOrchestratorSession({}), 'acme/x')).toContain('single (default)');
    expect(formatOrchestratorSession(readOrchestratorSession({ repo: 'CorentinLumineau/monorepo' }), 'CorentinLumineau/monorepo')).toContain('batch (pilot)');
    expect(formatOrchestratorSession(readOrchestratorSession({ orchestrator_session: { granularity: 'initiative' } }))).toContain('initiative (declared)');
  });
});
