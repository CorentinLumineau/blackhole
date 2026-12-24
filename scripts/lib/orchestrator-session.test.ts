import { describe, expect, test } from 'bun:test';
import type { QueueIssue } from './campaign-status/types.ts';
import {
  buildSessionHandoff,
  formatOrchestratorSession,
  guardrailHandoffMinutes,
  ORCHESTRATOR_SESSION_DEFAULTS,
  readOrchestratorSession,
  SESSION_PILOT_REPOS,
  sessionAllowsDisjointParallelism,
  sessionLotsConflict,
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
      expect(sessionAllowsDisjointParallelism(session)).toBe(true);
    }
  });

  test('an explicit single on a pilot repo wins', () => {
    const session = readOrchestratorSession({ repo: 'CorentinLumineau/blackhole', orchestrator_session: { granularity: 'single' } });
    expect(session.granularity).toBe('single');
    expect(session.declared).toBe('single');
    expect(sessionSharesWorktree(session)).toBe(false);
    expect(sessionAllowsDisjointParallelism(session)).toBe(false);
  });

  test('an explicit batch on any repo wins', () => {
    const session = readOrchestratorSession({
      repo: 'acme/widgets',
      orchestrator_session: { granularity: 'batch', guardrail_minutes: 240, guardrail_percent: 80 },
    });
    expect(session).toMatchObject({ granularity: 'batch', declared: 'batch', guardrail_minutes: 240, guardrail_percent: 80 });
  });

  test('initiative is first-class and shares a worktree', () => {
    const session = readOrchestratorSession({ orchestrator_session: { granularity: 'initiative' } });
    expect(session.granularity).toBe('initiative');
    expect(sessionSharesWorktree(session)).toBe(true);
    expect(sessionRequestsAffinityGroups(session)).toBe(false);
    expect(sessionAllowsDisjointParallelism(session)).toBe(true);
  });

  test('batch requests affinity groups; single and initiative do not', () => {
    expect(sessionRequestsAffinityGroups(readOrchestratorSession({ orchestrator_session: { granularity: 'batch' } }))).toBe(true);
    expect(sessionRequestsAffinityGroups(readOrchestratorSession({}))).toBe(false);
    expect(sessionRequestsAffinityGroups(readOrchestratorSession({ orchestrator_session: { granularity: 'initiative' } }))).toBe(false);
  });

  test('guardrail and batch bounds round-trip inside the allowed range', () => {
    const session = readOrchestratorSession({
      orchestrator_session: { granularity: 'batch', guardrail_minutes: 300, guardrail_percent: 85, batch_min_issues: 5, batch_max_issues: 10 },
    });
    expect(session.guardrail_minutes).toBe(300);
    expect(session.guardrail_percent).toBe(85);
    expect(session.batch_min_issues).toBe(5);
    expect(session.batch_max_issues).toBe(10);
    expect(guardrailHandoffMinutes(session)).toBe(255);
  });
});

describe('readOrchestratorSession rejects a bad block with the full key path', () => {
  const cases: Array<[string, unknown, string]> = [
    ['a non-object block', 'batch', 'orchestrator_session: expected an object'],
    ['an unknown key', { extra: 1 }, 'orchestrator_session.extra: unknown key'],
    ['the retired slot_minutes key', { slot_minutes: 120 }, 'orchestrator_session.slot_minutes: unknown key'],
    ['a granularity outside the enum', { granularity: 'wave' }, 'orchestrator_session.granularity: expected "single", "batch" or "initiative"'],
    ['a guardrail below 60', { guardrail_minutes: 59 }, 'orchestrator_session.guardrail_minutes: expected an integer 60–600'],
    ['a guardrail above 600', { guardrail_minutes: 601 }, 'orchestrator_session.guardrail_minutes: expected an integer 60–600'],
    ['a non-integer guardrail', { guardrail_minutes: 90.5 }, 'orchestrator_session.guardrail_minutes: expected an integer 60–600'],
    ['a percent of 0', { guardrail_percent: 0 }, 'orchestrator_session.guardrail_percent: expected an integer 1–100'],
    ['min above max', { batch_min_issues: 10, batch_max_issues: 5 }, 'orchestrator_session.batch_min_issues: must be <= batch_max_issues'],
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

describe('sessionLotsConflict', () => {
  const issue = (paths: string[]): QueueIssue => ({ touch_paths: paths });

  test('overlapping members always conflict', () => {
    expect(sessionLotsConflict({ '1': issue(['a/x.ts']), '2': issue(['b/y.ts']) }, [1, 2], [2, 3])).toBe(true);
  });

  test('lots that share a file conflict', () => {
    const issues = { '1': issue(['scripts/a.ts']), '2': issue(['scripts/a.ts']), '3': issue(['src/b.ts']) };
    expect(sessionLotsConflict(issues, [1], [2])).toBe(true);
    expect(sessionLotsConflict(issues, [1], [3])).toBe(false);
  });
});

describe('buildSessionHandoff', () => {
  const session = readOrchestratorSession({ orchestrator_session: { granularity: 'batch' } });

  test('a lot still in progress under the guardrail continues', () => {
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
      remaining_minutes: 225,
      worktree_issue: 10,
      next: 'continue',
      reason: 'in-progress',
    });
  });

  test('lot delivery wins over the guardrail', () => {
    const handoff = buildSessionHandoff({
      session,
      lotLead: 10,
      members: [10],
      startedAt: '2026-12-24T10:00:00.000Z',
      now: '2026-12-24T14:15:00.000Z',
      lotComplete: true,
    });
    expect(handoff.next).toBe('deliver');
    expect(handoff.reason).toBe('lot-complete');
    expect(handoff.remaining_minutes).toBe(0);
  });

  test('the 5h×85% guardrail rotates without treating duration as the goal', () => {
    const handoff = buildSessionHandoff({
      session,
      lotLead: 10,
      members: [10],
      startedAt: '2026-12-24T10:00:00.000Z',
      now: '2026-12-24T14:15:00.000Z',
    });
    expect(handoff.next).toBe('rotate');
    expect(handoff.reason).toBe('guardrail');
    expect(handoff.remaining_minutes).toBe(0);
  });

  test('a stall rotates before the guardrail', () => {
    const handoff = buildSessionHandoff({
      session,
      lotLead: 10,
      members: [10],
      startedAt: '2026-12-24T10:00:00.000Z',
      now: '2026-12-24T10:30:00.000Z',
      stalled: true,
    });
    expect(handoff).toMatchObject({ next: 'rotate', reason: 'stall', remaining_minutes: 225 });
  });
});

describe('formatOrchestratorSession', () => {
  test('names default, pilot and declared origins', () => {
    expect(formatOrchestratorSession(readOrchestratorSession({}), 'acme/x')).toBe(
      'single (default), 300min×85% guardrail, per-issue',
    );
    expect(formatOrchestratorSession(readOrchestratorSession({ repo: 'CorentinLumineau/monorepo' }), 'CorentinLumineau/monorepo')).toContain(
      'batch (pilot), 300min×85% guardrail, shared-worktree, disjoint-parallel',
    );
    expect(formatOrchestratorSession(readOrchestratorSession({ orchestrator_session: { granularity: 'initiative' } }))).toContain(
      'initiative (declared)',
    );
  });
});
