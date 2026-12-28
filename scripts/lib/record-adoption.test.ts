import { describe, expect, test } from 'bun:test';
import type { QueueIssue } from './campaign-status/types.ts';
import type { Manifest } from './carry-staged-artifacts.ts';
import { drainStep } from './pareto-order.ts';
import { planAdopt, planAdvance, planAttempt } from './record-adoption.ts';

const NOW = '2026-12-10T12:00:00.000Z';
type Queue = { refreshed_at?: string; issues: Record<string, QueueIssue> };
const view = (number: number, headRefName: string, over: Record<string, unknown> = {}) => ({ number, state: 'OPEN', headRefName, isCrossRepository: false, ...over });
const adopt = (queue: Queue, issue: number, pr: number, headRef: string, prView: unknown = view(pr, headRef)) =>
  planAdopt({ queue, issue, pr, headRef, prView, now: NOW });
const issueOf = (r: ReturnType<typeof planAdopt>, n: number): QueueIssue => {
  if (!r.ok || !r.recorded) throw new Error('expected a recorded plan');
  return (r.queue as Queue).issues[String(n)];
};

const planEntry = (target = 'documentation/plans/plan-x.md') => ({
  route: 'plan', sub_mode: null, produced_by: 'planner', declared_at: NOW,
  staged_path: '.blackhole/staged/9/plan-x.md', target_path: target, target_kind: 'new_file',
});
const manifest = (...entries: unknown[]): Manifest => ({ issue: 9, updated_at: NOW, entries: entries as Manifest['entries'] });
const cleanRoute = { needs_split: false, needs_clarification: false, needs_design: false, needs_brainstorm: false, needs_research: false, needs_investigation: false, needs_analysis: false };
const adoptedQueue = (stage: 'plan' | 'carry' | 'done', extra: QueueIssue = {}): Queue => ({
  issues: { '9': { status: 'blocked', phase: 'review', pr: 90, route: cleanRoute as never, adopted: { pr: 90, head_ref: 'bot/x', at: NOW, stage }, ...extra } },
});
const reason = (r: { ok: boolean; reason?: string }): string => (r.ok ? '' : (r.reason as string));

const LIVE: Array<[number, QueueIssue, number, string]> = [
  [2083, { phase: 'handle', status: 'blocked', notes: 'awaiting-plan (#2141): adopted antigravity PR needs a plan' }, 2131, 'antigravity/issue-2083'],
  [2133, { phase: 'review', status: 'blocked', route: null as never, notes: 'another lane: stitch' }, 2108, 'stitch/milestone-pr-sizing-config-doctor-warn-jm0-c33a135f-a204-4dbb-8259-48c6ad41d7ad'],
  [2134, { phase: 'review', status: 'blocked', notes: 'open PR: stitch' }, 2110, 'stitch/fix-queue-scheduling-owner-gate-kaizen-jm1-3ac35c57-ed23-4d90-8b27-9020ef110ca3'],
  [2135, { phase: 'review', status: 'blocked', notes: 'another lane: stitch' }, 2111, 'stitch/enforce-ledger-reconciliation-gh-budget-gates-jm0-29ec2ca5-9ea0-4e33-8cc1-5c2c73a54880'],
];

describe('planAdopt', () => {
  test('migrates the four parked adopted PRs from #2141', () => {
    for (const [n, entry, pr, head] of LIVE) {
      const queue: Queue = { issues: { [String(n)]: { ...entry, pr: null } } };
      const out = issueOf(adopt(queue, n, pr, head), n);
      expect(out.adopted).toEqual({ pr, head_ref: head, at: NOW, stage: 'plan' });
      expect(out.pr).toBe(pr);
      expect(out.notes).toBeNull();
      expect(out.status).toBe(entry.status);
      expect(out.phase).toBe(entry.phase);
      expect(out.dispatch).toBeUndefined();
      // The marker alone makes the entry drain work again.
      expect(drainStep(out)).toEqual({ kind: 'worker', step: 'plan', weight: 'light' });
    }
  });

  test('an awaiting-plan (#2141) note is cleared, because left in place drainStep holds the entry as owner', () => {
    const entry: QueueIssue = { status: 'blocked', phase: 'handle', pr: 2131, notes: 'awaiting-plan (#2141): adopted PR needs a plan' };
    expect(drainStep({ ...entry, adopted: { pr: 2131, head_ref: 'a/b', at: NOW, stage: 'plan' } })).toEqual({ kind: 'held', reason: 'owner', weight: null });
    expect(issueOf(adopt({ issues: { '2083': entry } }, 2083, 2131, 'a/b'), 2083).notes).toBeNull();
  });

  test('refuses an entry that waits for the owner to accept its issue', () => {
    expect(reason(adopt({ issues: { '9': { status: 'blocked', awaiting_acceptance: true } } }, 9, 90, 'a/b'))).toContain('waits for the owner to accept it');
  });

  test('keeps awaiting-plan-approval and any other note', () => {
    for (const notes of ['awaiting-plan-approval: owner reading', 'ci-red', 'artifact-unpromoted']) {
      expect(issueOf(adopt({ issues: { '9': { status: 'blocked', notes } } }, 9, 90, 'a/b'), 9).notes).toBe(notes);
    }
  });

  test('exhausted CI fix rounds of another pull request do not come along, linked to it or not', () => {
    const notes = 'awaiting-user: CI fix rounds exhausted at 3/3 on PR #80';
    for (const pr of [80, null]) {
      const out = issueOf(adopt({ issues: { '9': { status: 'blocked', pr, notes, review_iteration: 3 } } }, 9, 90, 'a/b'), 9);
      expect(out).toMatchObject({ pr: 90, status: 'ready', notes: null, review_iteration: 0 });
    }
    const own = issueOf(adopt({ issues: { '9': { status: 'blocked', pr: null, notes: notes.replace('80', '90'), review_iteration: 3 } } }, 9, 90, 'a/b'), 9);
    expect(own).toMatchObject({ pr: 90, status: 'blocked', review_iteration: 3 });
  });

  test('clears an adoption note revealed after takenBy strips an older PR CI-limit prefix', () => {
    const entry: QueueIssue = {
      status: 'blocked',
      phase: 'handle',
      pr: 80,
      review_iteration: 3,
      notes: 'awaiting-user: CI fix rounds exhausted at 3/3 on PR #80; awaiting-plan (#2141): adopted PR needs a plan',
    };
    const out = issueOf(adopt({ issues: { '2083': entry } }, 2083, 90, 'a/b'), 2083);
    expect(out.notes).toBeNull();
    expect(out.pr).toBe(90);
    expect(out.review_iteration).toBe(0);
    expect(drainStep(out)).toEqual({ kind: 'worker', step: 'plan', weight: 'light' });

    const ownerApproval: QueueIssue = {
      status: 'blocked',
      phase: 'handle',
      pr: 80,
      review_iteration: 3,
      notes: 'awaiting-user: CI fix rounds exhausted at 3/3 on PR #80; awaiting-plan-approval: owner reading',
    };
    const kept = issueOf(adopt({ issues: { '2083': ownerApproval } }, 2083, 90, 'a/b'), 2083);
    expect(kept.notes).toBe('awaiting-plan-approval: owner reading');
  });

  test('is a no-op when the same marker exists, whatever its stage', () => {
    const q = adoptedQueue('carry');
    expect(adopt(q, 9, 90, 'bot/x')).toEqual({ ok: true, recorded: false });
  });

  test.each([
    ['an absent queue entry', (q: Queue) => adopt(q, 77, 90, 'a/b'), 'not in queue'],
    ['a cross-repository PR', (q: Queue) => adopt(q, 9, 90, 'a/b', view(90, 'a/b', { isCrossRepository: true })), 'cross-repository'],
    ['a PR view that does not prove same-repository', (q: Queue) => adopt(q, 9, 90, 'a/b', { number: 90, state: 'OPEN', headRefName: 'a/b' }), 'cross-repository'],
    ['a closed PR', (q: Queue) => adopt(q, 9, 90, 'a/b', view(90, 'a/b', { state: 'CLOSED' })), 'OPEN'],
    ['a head branch that differs from --head-ref', (q: Queue) => adopt(q, 9, 90, 'a/b', view(90, 'c/d')), 'head'],
    ['a PR number that differs from --pr', (q: Queue) => adopt(q, 9, 90, 'a/b', view(91, 'a/b')), 'number'],
    ['a live another-session hold', (q: Queue) => adopt({ issues: { '9': { ...q.issues['9'], notes: 'another session: abc' } } }, 9, 90, 'a/b'), 'another session'],
  ])('refuses %s', (_name, run, needle) => {
    const queue: Queue = { issues: { '9': { status: 'blocked', notes: 'another lane: x' } } };
    const r = run(queue);
    expect(r.ok).toBe(false);
    expect(reason(r)).toContain(needle);
  });
});

describe('planAdopt, review state', () => {
  const reviewed: QueueIssue = { status: 'ready', review_iteration: 3, last_review: { status: 'changes_requested', head_sha: 'aaa', at: NOW } };

  test('the verdict and the round count of another PR are left behind', () => {
    const out = issueOf(adopt({ issues: { '9': { ...reviewed, pr: 40 } } }, 9, 90, 'a/b'), 9);
    expect(out).toMatchObject({ pr: 90, review_iteration: 0 });
    expect(out.last_review).toBeUndefined();
  });

  test('those of the adopted PR itself are kept', () => {
    expect(issueOf(adopt({ issues: { '9': { ...reviewed, pr: 90 } } }, 9, 90, 'a/b'), 9)).toMatchObject(reviewed);
  });
});

describe('planAdvance', () => {
  const adv = (queue: Queue, to: 'carry' | 'done', m: Manifest | null, diff: string[] = []) => planAdvance({ queue, issue: 9, to, manifest: m, diffLines: diff, now: NOW });
  const stageOf = (r: ReturnType<typeof planAdvance>): string => {
    if (!r.ok || !r.recorded) throw new Error('expected a recorded plan');
    return (r.queue as Queue).issues['9'].adopted?.stage as string;
  };

  test('carry is refused with no valid plan manifest entry', () => {
    expect(reason(adv(adoptedQueue('plan'), 'carry', null))).toContain('plan');
    expect(reason(adv(adoptedQueue('plan'), 'carry', manifest({ route: 'plan' })))).toContain('plan');
  });
  test('carry is refused with route null and with an unresolved needs_ flag', () => {
    expect(reason(adv(adoptedQueue('plan', { route: null as never }), 'carry', manifest(planEntry())))).toContain('route');
    expect(reason(adv(adoptedQueue('plan', { route: { ...cleanRoute, needs_analysis: true } as never }), 'carry', manifest(planEntry())))).toContain('needs_analysis');
    expect(reason(adv(adoptedQueue('plan', { route: { ...cleanRoute, confidence: { design: 55 } } as never }), 'carry', manifest(planEntry())))).toContain('needs_design (design confidence 55 is below 70)');
    expect(stageOf(adv(adoptedQueue('plan', { route: { ...cleanRoute, confidence: { design: 70 } } as never }), 'carry', manifest(planEntry())))).toBe('carry');
  });
  test('carry is accepted with a valid plan entry and a clean route', () => {
    expect(stageOf(adv(adoptedQueue('plan'), 'carry', manifest(planEntry())))).toBe('carry');
  });
  test('done is refused when the diff lacks the plan target, accepted when it has it', () => {
    const m = manifest(planEntry());
    expect(reason(adv(adoptedQueue('carry'), 'done', m, ['src/other.ts']))).toContain('documentation/plans/plan-x.md');
    expect(stageOf(adv(adoptedQueue('carry'), 'done', m, ['src/other.ts', 'documentation/plans/plan-x.md']))).toBe('done');
  });
  test('done is refused with no plan entry even when the diff is empty of targets', () => {
    expect(adv(adoptedQueue('carry'), 'done', null, ['a.ts']).ok).toBe(false);
  });
  test('backward moves and skips are refused', () => {
    const m = manifest(planEntry());
    expect(adv(adoptedQueue('carry'), 'carry', m)).toEqual({ ok: true, recorded: false });
    expect(adv(adoptedQueue('done'), 'carry', m).ok).toBe(false);
    expect(reason(adv(adoptedQueue('plan'), 'done', m, ['documentation/plans/plan-x.md']))).toContain('from plan to done');
  });
  test('an entry with no live marker is refused', () => {
    expect(adv({ issues: { '9': { status: 'blocked', pr: 90 } } }, 'carry', manifest(planEntry())).ok).toBe(false);
    expect(adv({ issues: { '9': { ...adoptedQueue('plan').issues['9'], pr: 91 } } }, 'carry', manifest(planEntry())).ok).toBe(false);
  });
});

describe('planAttempt', () => {
  const attempt = (queue: Queue, outcome: 'blocked' | 'failed') => planAttempt({ queue, issue: 9, outcome, now: NOW });
  const entry = (r: ReturnType<typeof planAttempt>): QueueIssue => {
    if (!r.ok || !r.recorded) throw new Error('expected a recorded plan');
    return (r.queue as Queue).issues['9'];
  };

  test('blocked writes the awaiting-plan-approval note at once', () => {
    const out = entry(attempt(adoptedQueue('plan'), 'blocked'));
    expect(out.notes).toBe('awaiting-plan-approval: adoption plan blocked');
    expect(out.adopted?.plan_attempts).toBe(1);
  });
  test('failed writes the note on the second attempt, not the first', () => {
    const first = entry(attempt(adoptedQueue('plan'), 'failed'));
    expect(first.notes ?? null).toBeNull();
    expect(first.adopted?.plan_attempts).toBe(1);
    const second = entry(attempt({ issues: { '9': first } }, 'failed'));
    expect(second.notes).toBe('awaiting-plan-approval: adoption plan failed');
    expect(second.adopted?.plan_attempts).toBe(2);
  });
  test('an attempt never changes status, phase or dispatch', () => {
    const out = entry(attempt(adoptedQueue('plan'), 'blocked'));
    expect(out.status).toBe('blocked');
    expect(out.phase).toBe('review');
    expect(out.dispatch).toBeUndefined();
  });
  test('is refused once the stage is past plan, or without a live marker', () => {
    expect(attempt(adoptedQueue('carry'), 'failed').ok).toBe(false);
    expect(attempt({ issues: { '9': { status: 'blocked' } } }, 'failed').ok).toBe(false);
  });
});

describe('adoption flow', () => {
  test('adopted PR with sound code reaches LGTM with no hand edit (#2141)', () => {
    let queue: Queue = { issues: { '9': { status: 'blocked', phase: 'review', pr: 90, notes: 'another lane: stitch', route: cleanRoute as never } } };
    const step = () => drainStep(queue.issues['9']);
    const apply = (r: { ok: boolean; recorded?: boolean; queue?: unknown; reason?: string }) => {
      if (!r.ok || !r.recorded) throw new Error(`step refused: ${r.reason}`);
      queue = r.queue as Queue;
    };
    const m = manifest(planEntry());

    apply(planAdopt({ queue, issue: 9, pr: 90, headRef: 'stitch/x', prView: view(90, 'stitch/x'), now: NOW }));
    expect(step()).toEqual({ kind: 'worker', step: 'plan', weight: 'light' });

    apply(planAdvance({ queue, issue: 9, to: 'carry', manifest: m, diffLines: [], now: NOW }));
    expect(step()).toEqual({ kind: 'worker', step: 'promote-artifact', weight: 'light' });

    apply(planAdvance({ queue, issue: 9, to: 'done', manifest: m, diffLines: ['documentation/plans/plan-x.md'], now: NOW }));
    expect(step()).toEqual({ kind: 'worker', step: 'review', weight: 'light' });

    queue = { issues: { '9': { ...queue.issues['9'], pr_facts: { state: 'open', verdict: 'LGTM', mergeable: true, read_at: NOW } } } };
    expect(step()).toEqual({ kind: 'action', action: 'merge-gate', weight: 'light' });
  });
});
