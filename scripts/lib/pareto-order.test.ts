import { describe, expect, test } from 'bun:test';
import { PARK_REASON } from './campaign-status/pending-decisions.ts';
import type { Initiative, QueueIssue } from './campaign-status/types.ts';
import type { PaceGateVerdict } from './pace-gate.ts';
import { checkBatch, drainStep, hasOwnerHold, heldOf, orderIssues, orderReady, planWave, readyHold, releaseOwnSessionHolds, waveOf, type DrainStep, type WaveInput } from './pareto-order.ts';
import { checkProposal } from './wave-plan.ts';
import { PR_SIZING_DEFAULTS, type PrSizing } from './pr-sizing.ts';
import type { ResourceGateVerdict } from './resource-gate.ts';
import type { UsageVerdict, UsageVerdictName } from './usage-budget.ts';

const p = (gain: number, effort: number) => ({ gain, effort, priority: gain * (11 - effort) });
const ready = (extra: QueueIssue = {}): QueueIssue => ({ status: 'ready', ...extra });
// priority 48 = (8,5); 70 = (10,4) = (7,1), so #2, #3 and #5 tie on priority and differ on effort.
const fixture = (): Record<string, QueueIssue> => ({
  '1': ready({ pareto: p(8, 5) }),
  '2': ready({ pareto: p(10, 4) }),
  '3': ready({ pareto: p(7, 1) }),
  '4': ready(),
  '5': ready({ pareto: p(7, 1) }),
  '6': ready({ pareto: p(10, 1), depends_on: [1] }),
});

// What a spawn round would start: the issue numbers of `planWave`'s units, one slot each.
const spawn = (issues: Record<string, QueueIssue>, slots: number, pins: number[] = []): number[] =>
  planWave({ campaigns: [{ repo: 'r', issues, userQueueOrder: pins }], parallelMax: slots }).units.map((u) => u.issue);

describe('waveOf', () => {
  test('no deps is wave 0; an unmet dep adds a wave; a merged or closed dep does not', () => {
    const issues = {
      '1': { status: 'in-flight' },
      '2': ready({ depends_on: [1] }),
      '3': ready({ depends_on: [2] }),
      '4': { status: 'merged' },
      '5': ready({ depends_on: [4] }),
      '6': ready({ depends_on: [1, 3] }),
    } as Record<string, QueueIssue>;
    const { waves, cycles } = waveOf(issues);
    expect(waves).toEqual({ 1: 0, 2: 1, 3: 2, 4: 0, 5: 0, 6: 3 });
    expect(cycles).toEqual([]);
  });
  test('a cycle terminates with a stable wave and is reported', () => {
    const issues = { '1': ready({ depends_on: [2] }), '2': ready({ depends_on: [1] }) } as Record<string, QueueIssue>;
    const first = waveOf(issues);
    expect(first.cycles).toEqual([1]); // the issue where the cycle closes
    expect(waveOf(issues).waves).toEqual(first.waves);
  });
});

describe('orderReady', () => {
  test('wave, then priority desc, then effort asc, then issue number; unscored last in its wave', () => {
    // 70s: #2 effort 4, #3 and #5 effort 1 -> effort asc puts 3,5 before 2; number asc breaks 3 vs 5.
    expect(orderReady(fixture())).toEqual([3, 5, 2, 1, 4, 6]);
  });
  test('in-flight and blocked issues without an open PR stay out', () => {
    const issues = { ...fixture(), '3': { status: 'in-flight', pareto: p(10, 1) }, '5': { status: 'blocked' } } as Record<string, QueueIssue>;
    expect(orderReady(issues)).toEqual([2, 1, 4, 6]);
  });
  test('the stored priority is the key, not the label', () => {
    const issues = {
      '1': ready({ labels: ['pareto:P1'], pareto: p(2, 9) }),
      '2': ready({ labels: ['pareto:P4'], pareto: { gain: 9, effort: 1, priority: 90 } }),
    } as Record<string, QueueIssue>;
    expect(orderReady(issues)).toEqual([2, 1]);
  });
});

describe('orderIssues', () => {
  test('a pin moves an issue to the front of its own wave, never over a lower wave', () => {
    const all = () => true;
    expect(orderIssues(fixture(), all, [4, 6])).toEqual([4, 3, 5, 2, 1, 6]);
    expect(orderIssues(fixture(), all, [6])).toEqual([3, 5, 2, 1, 4, 6]);
  });
  test('pins order pinned issues by their position in user_queue_order', () => {
    expect(orderIssues(fixture(), (i) => i.status === 'ready', [5, 3]).slice(0, 2)).toEqual([5, 3]);
  });
  test('the include predicate selects the issues, whatever their status', () => {
    const issues = { '1': { status: 'blocked', pareto: p(1, 1) }, '2': { status: 'merged' } } as Record<string, QueueIssue>;
    expect(orderIssues(issues, (i) => i.status !== 'merged')).toEqual([1]);
  });
});

const openPr = (extra: QueueIssue = {}): QueueIssue => ({ status: 'in-flight', phase: 'review', pr: 10, route: {}, ...extra });
const facts = (verdict: string | null, mergeable: boolean | null = true, state: 'open' | 'merged' | 'closed-unmerged' | 'unknown' = 'open') =>
  ({ pr_facts: { state, verdict, mergeable, read_at: '2026-12-02T00:00:00.000Z' } }) as QueueIssue;
const watch = (state: 'awaiting-ci' | 'ready' | 'needs-fix', pr = 10): QueueIssue => ({ ci_watch: { pr, head: 'sha', state, awaiting_since: 't', settled_at: null } });
const worker = (step: string, weight: 'light' | 'heavy'): DrainStep => ({ kind: 'worker', step, weight }) as DrainStep;
const action = (name: string): DrainStep => ({ kind: 'action', action: name, weight: 'light' }) as DrainStep;
const held = (reason: string): DrainStep => ({ kind: 'held', reason, weight: null }) as DrainStep;

const adoptedPr = (stage: 'plan' | 'carry' | 'done', extra: QueueIssue = {}): QueueIssue =>
  openPr({ status: 'blocked', adopted: { pr: 10, head_ref: 'antigravity/issue-9', at: '2026-12-10T00:00:00.000Z', stage }, ...extra });

describe('drainStep adopted entry (#2141)', () => {
  test.each([
    ['plan despite another lane note', adoptedPr('plan', { notes: 'another lane: antigravity' }), worker('plan', 'light')],
    ['plan with NEEDS_CHANGES is plan, never fix-round', adoptedPr('plan', facts('NEEDS_CHANGES')), worker('plan', 'light')],
    ['plan with no note and no facts', adoptedPr('plan'), worker('plan', 'light')],
    ['another session stays foreign', adoptedPr('plan', { notes: 'another session: x' }), held('foreign')],
    ['awaiting-plan-approval stays owner', adoptedPr('plan', { notes: 'awaiting-plan-approval: adoption plan blocked' }), held('owner')],
    ['awaiting-owner-on-return is owner', adoptedPr('plan', { notes: 'awaiting-owner-on-return' }), held('owner')],
    ['an uncleared awaiting-plan (#2141) note holds as owner', adoptedPr('plan', { notes: 'awaiting-plan (#2141): adoption' }), held('owner')],
    ['trunk fix stays held', adoptedPr('plan', { notes: 'waiting-on-trunk-fix #9' }), held('trunk-fix')],
    ['delivered-at-LGTM at stage plan is held owner-merge, not planned', adoptedPr('plan', { notes: 'delivered-at-LGTM (leave-open)' }), held('owner-merge')],
    ['needs-owner at stage plan is held owner-merge, not planned', adoptedPr('plan', { notes: 'needs-owner: modifies .github/workflows/verify.yml' }), held('owner-merge')],
    ['non-open pr_facts at stage plan is held', adoptedPr('plan', facts(null, null, 'merged')), held('pr-state-unknown')],
    ['carry promotes the artifact', adoptedPr('carry', facts('NEEDS_CHANGES')), worker('promote-artifact', 'light')],
    ['done with no verdict reviews', adoptedPr('done'), worker('review', 'light')],
    ['done with LGTM merges', adoptedPr('done', facts('LGTM')), action('merge-gate')],
    ['done with NEEDS_CHANGES is a fix round', adoptedPr('done', facts('NEEDS_CHANGES')), worker('fix-round', 'heavy')],
    ['a stale marker (adopted.pr differs) is ignored', openPr({ adopted: { pr: 99, head_ref: 'x', at: 't', stage: 'plan' }, ...facts('NEEDS_CHANGES') }), worker('fix-round', 'heavy')],
    ['a live dispatch stamp still wins', adoptedPr('plan', { dispatch: { receipt_id: 'r', role: 'planner', step: 'plan', at: 't' } }), held('running')],
  ] as Array<[string, QueueIssue, DrainStep]>)('%s', (_name, issue, expected) => {
    expect(drainStep(issue)).toEqual(expected);
  });
});

describe('drainStep own PR with no recorded route', () => {
  test.each([
    ['no verdict routes before review', openPr({ route: undefined }), worker('router', 'light')],
    ['an LGTM PR routes before the merge gate', openPr({ route: undefined, ...facts('LGTM') }), worker('router', 'light')],
    ['a recorded route reviews', openPr(), worker('review', 'light')],
    ['one router spawn so far still routes', openPr({ route: undefined, router_attempts: 1 }), worker('router', 'light')],
    ['the attempt limit parks the entry for the owner', openPr({ route: undefined, router_attempts: 2 }), held('owner')],
    ['a recorded route is never routed again whatever the counter', openPr({ router_attempts: 2 }), worker('review', 'light')],
    ['an owner gate still holds first', openPr({ route: undefined, status: 'blocked', notes: 'awaiting-user-clarification' }), held('owner')],
    ['a non-open PR still holds first', openPr({ route: undefined, ...facts(null, null, 'merged') }), held('pr-state-unknown')],
  ] as Array<[string, QueueIssue, DrainStep]>)('%s', (_name, issue, expected) => {
    expect(drainStep(issue)).toEqual(expected);
  });

  test('wave planning spawns the router step for it, ahead of a new ready issue', () => {
    const issues = { '1': ready({ pareto: p(10, 1) }), '2': openPr({ route: undefined }) };
    const { units } = planWave({ campaigns: [{ repo: 'r', issues, userQueueOrder: [] }], parallelMax: 2 });
    expect(units.map((u) => [u.issue, u.kind === 'drain' ? u.step : null])).toEqual([[2, 'router'], [1, null]]);
  });
});

describe('drainStep', () => {
  test.each([
    ['1 stamped', openPr({ dispatch: { receipt_id: 'r', role: 'implementer', step: 'fix-round', at: 't' }, ...facts('LGTM') }), held('running')],
    ['2 another lane', openPr({ status: 'blocked', notes: 'another lane: in-progress:antigravity' }), held('foreign')],
    ['2 open PR', openPr({ status: 'blocked', notes: 'open PR: renovate/foo' }), held('foreign')],
    ['2 another session', openPr({ status: 'blocked', notes: 'another session: abc' }), held('foreign')],
    ['3 awaiting-user', openPr({ status: 'blocked', notes: 'awaiting-user-clarification' }), held('owner')],
    ['3 awaiting-plan', openPr({ status: 'blocked', notes: 'awaiting-plan-approval' }), held('owner')],
    ['3 awaiting-owner-on-return', openPr({ status: 'blocked', notes: PARK_REASON }), held('owner')],
    ['3 linked-pr-landed', openPr({ status: 'blocked', notes: 'linked-pr-landed #10' }), held('owner')],
    ['4 trunk fix', openPr({ status: 'blocked', notes: 'waiting-on-trunk-fix #9' }), held('trunk-fix')],
    ['5 delivered', openPr({ notes: 'delivered-at-LGTM (leave-open) — awaiting human merge', ...facts('LGTM') }), held('owner-merge')],
    ['5 needs-chef', openPr({ notes: 'needs-chef: workflows' }), held('owner-merge')],
    ['5 needs-owner', openPr({ status: 'blocked', notes: 'needs-owner: modifies .github/workflows/verify.yml — workflow owner gate' }), held('owner-merge')],
    ['6 merged state', openPr(facts('LGTM', true, 'merged')), held('pr-state-unknown')],
    ['6 unknown state', openPr(facts(null, null, 'unknown')), held('pr-state-unknown')],
    ['7 no verdict', openPr(facts(null)), worker('review', 'light')],
    ['7 unknown verdict', openPr(facts('PENDING')), worker('review', 'light')],
    ['8 needs changes', openPr(facts('NEEDS_CHANGES')), worker('fix-round', 'heavy')],
    ['8 critical', openPr(facts('CRITICAL_ISSUES')), worker('fix-round', 'heavy')],
    ['9 ci-red', openPr({ notes: 'ci-red', ...facts('LGTM') }), worker('ci-fix', 'heavy')],
    ['10 conflicting', openPr(facts('LGTM', false)), worker('rebase', 'heavy')],
    ['10 restack', openPr({ notes: 'restack', ...facts('LGTM') }), worker('rebase', 'heavy')],
    ['10 semantic conflict', openPr({ status: 'blocked', notes: 'merge-conflict-semantic:a.ts', ...facts('LGTM') }), worker('rebase', 'heavy')],
    ['11 artifact', openPr({ notes: 'artifact-unpromoted', ...facts('LGTM') }), worker('promote-artifact', 'light')],
    ['12 label', openPr({ notes: 'label-missing', ...facts('LGTM') }), action('fix-metadata')],
    ['13 clean', openPr(facts('LGTM')), action('merge-gate')],
    ['async CI still running', openPr({ ...facts('LGTM'), ...watch('awaiting-ci') }), held('awaiting-ci')],
    ['async CI running on a merge_hold PR', openPr({ ...facts('LGTM'), ...watch('awaiting-ci'), merge_hold: true }), held('awaiting-ci')],
    ['async CI green', openPr({ ...facts('LGTM'), ...watch('ready') }), action('merge-gate')],
    ['async CI red', openPr({ ...facts('LGTM'), ...watch('needs-fix') }), worker('ci-fix', 'heavy')],
    ['async CI running, not reviewed yet', openPr({ ...facts(null), ...watch('awaiting-ci') }), worker('review', 'light')],
    ['async CI red, changes requested', openPr({ ...facts('NEEDS_CHANGES'), ...watch('needs-fix') }), worker('fix-round', 'heavy')],
    ['async CI running, conflicting', openPr({ ...facts('LGTM', false), ...watch('awaiting-ci') }), worker('rebase', 'heavy')],
    ['a watch of another PR says nothing', openPr({ ...facts('LGTM'), ...watch('needs-fix', 999) }), action('merge-gate')],
    ['13 mergeable unread is not clean but is not a conflict', openPr(facts('LGTM', null)), action('merge-gate')],
  ] as Array<[string, QueueIssue, DrainStep]>)('row %s', (_row, issue, expected) => {
    expect(drainStep(issue)).toEqual(expected);
  });

  test('an unstamped in-flight PR at phase review with no pr_facts reads as review', () => {
    expect(drainStep({ status: 'in-flight', phase: 'review', pr: 12, route: {} })).toEqual(worker('review', 'light'));
  });

  test('a stamped entry with no PR is held running; a done entry or one with neither PR nor stamp is not drain work', () => {
    expect(drainStep({ status: 'in-flight', dispatch: { receipt_id: 'r', role: 'planner', step: 'plan', at: 't' } })).toEqual(held('running'));
    expect(drainStep({ status: 'merged', pr: 13 })).toBeNull();
    expect(drainStep({ status: 'closed', pr: 14 })).toBeNull();
    expect(drainStep({ status: 'ready' })).toBeNull();
    expect(drainStep({ status: 'in-flight' })).toBeNull();
  });

  test('foreign and delivered notes match only at the start; owner-gate tokens match as a substring', () => {
    expect(drainStep({ status: 'blocked', pr: 24, route: {}, notes: 'overlap with #9; another lane: later' })).toEqual(worker('review', 'light'));
    expect(drainStep({ status: 'in-flight', pr: 25, route: {}, notes: 'review then needs-chef' })).toEqual(worker('review', 'light'));
    expect(drainStep({ status: 'in-flight', pr: 28, route: {}, notes: 'review then needs-owner' })).toEqual(worker('review', 'light'));
    expect(drainStep({ status: 'blocked', pr: 26, route: {}, notes: 'open PR without colon' })).toEqual(worker('review', 'light'));
    expect(drainStep({ status: 'blocked', pr: 27, route: {}, notes: 'blocked; awaiting-plan later' })).toEqual(held('owner'));
  });

  test('a linked PR that landed while the issue stays open is held and never selected', () => {
    const landed = { status: 'blocked', phase: 'review', pr: 5825, notes: 'linked-pr-landed #5825' } as QueueIssue;
    const issues = { '42': landed, '43': { status: 'ready', phase: 'handle', pareto: p(5, 5) } } as Record<string, QueueIssue>;
    expect(orderReady(issues)).toEqual([43]);
    expect(spawn(issues, 4)).toEqual([43]);
    expect(heldOf(issues)).toEqual([{ issue: 42, reason: 'owner' }]);
  });
});

// Every `notes` token a playbook or script writes (`queue-dag.md` § notes and the parks outside it), on an open LGTM own PR.
describe('drainStep notes tokens (#2901)', () => {
  const merge = action('merge-gate');
  test.each([
    // [notes, step while `blocked`, step once no longer `blocked`]
    ['awaiting-user-clarification', held('owner'), held('owner')],
    ['awaiting-plan-approval', held('owner'), held('owner')],
    [PARK_REASON, held('owner'), held('owner')],
    ['linked-pr-landed #10', held('owner'), held('owner')],
    ['awaiting-design-approval', held('owner'), merge],
    ['awaiting-ruling-recheck', held('owner'), merge],
    ['awaiting-recovery-approval', held('owner'), merge],
    ['awaiting-investigation', held('owner'), merge],
    ['awaiting-po-sign-off', held('owner'), merge],
    ['blocked-escalated:Permanent:ci', held('owner'), merge],
    ['blocked-escalated:Transient:flaky', held('owner'), merge],
    ['merge-order cycle with #9', held('owner'), merge],
    ['recheck-released blocker-landed #3; merge-order cycle with #9', held('owner'), merge],
    ['waiting-on-trunk-fix #9', held('trunk-fix'), held('trunk-fix')],
    ['another lane: in-progress:cursor', held('foreign'), held('foreign')],
    ['another session: abc', held('foreign'), held('foreign')],
    ['open PR: renovate/foo', held('foreign'), held('foreign')],
    ['delivered-at-LGTM (leave-open)', held('owner-merge'), held('owner-merge')],
    ['needs-chef: workflows', held('owner-merge'), held('owner-merge')],
    ['needs-owner: workflow gate', held('owner-merge'), held('owner-merge')],
    ['merge-conflict-semantic:a.ts', worker('rebase', 'heavy'), worker('rebase', 'heavy')],
    ['restack', worker('rebase', 'heavy'), worker('rebase', 'heavy')],
    ['ci-red', worker('ci-fix', 'heavy'), worker('ci-fix', 'heavy')],
    ['artifact-unpromoted', worker('promote-artifact', 'light'), worker('promote-artifact', 'light')],
    ['label-missing', action('fix-metadata'), action('fix-metadata')],
    ['overlap with #9', merge, merge],
    ['pr-closed-unmerged #8', merge, merge],
    ['recheck-released owner-decision PD-01', merge, merge],
    ['recheck-released blocker-landed #3', merge, merge],
    ['dispatch-refused', merge, merge],
    ['environmental-blocker:implement', merge, merge],
    ['investigator-escalated', merge, merge],
  ] as Array<[string, DrainStep, DrainStep]>)('%s', (notes, whileBlocked, after) => {
    const issue = openPr({ notes, labels: ['needs-owner'], ...facts('LGTM') });
    expect(drainStep({ ...issue, status: 'blocked' })).toEqual(whileBlocked);
    expect(drainStep({ ...issue, status: 'in-flight' })).toEqual(after);
  });

  test.each([[null], ['NEEDS_CHANGES']])('an owner-parked PR with verdict %s gets no review or fix-round', (verdict) => {
    expect(drainStep(openPr({ status: 'blocked', notes: 'blocked-escalated:Permanent:ci', ...facts(verdict) }))).toEqual(held('owner'));
  });

  test.each(['investigator-escalated', 'dispatch-refused'])('a blocked PR noted %s gets no fix-round while that work runs', (notes) => {
    const issue = openPr({ notes, ...facts('NEEDS_CHANGES') });
    expect(drainStep({ ...issue, status: 'blocked' })).toEqual(held('running'));
    expect(drainStep({ ...issue, status: 'in-flight' })).toEqual(worker('fix-round', 'heavy'));
  });

  test('an adopted PR parked on the owner gets no adoption step', () => {
    expect(drainStep(adoptedPr('plan', { notes: 'awaiting-ruling-recheck' }))).toEqual(held('owner'));
  });

  test('merge_hold holds the merge and nothing before it', () => {
    expect(drainStep(openPr({ merge_hold: true, ...facts('LGTM') }))).toEqual(held('owner-merge'));
    expect(drainStep(openPr({ merge_hold: true, ...facts('NEEDS_CHANGES') }))).toEqual(worker('fix-round', 'heavy'));
    expect(drainStep(openPr({ merge_hold: false, ...facts('LGTM') }))).toEqual(merge);
  });
});

describe('readyHold', () => {
  test('names the gate that holds a ready entry, null when none does', () => {
    expect(readyHold(ready({ notes: 'awaiting-user-clarification' }))).toBe('owner');
    expect(readyHold(ready({ notes: PARK_REASON }))).toBe('owner');
    expect(readyHold(ready({ awaiting_acceptance: true }))).toBe('owner');
    expect(readyHold(ready({ labels: ['needs-owner'] }))).toBe('owner');
    expect(readyHold(ready({ labels: ['gate:pending'] }), 'gate:pending')).toBe('owner');
    expect(readyHold(ready({ labels: ['needs-owner'] }), 'gate:pending')).toBeNull();
    expect(readyHold(ready({ notes: 'another lane: in-progress:x' }))).toBe('foreign');
    expect(readyHold(ready({ notes: 'waiting-on-trunk-fix #4' }))).toBe('trunk-fix');
    expect(readyHold(ready({ notes: 'overlap with #9' }))).toBeNull();
    expect(readyHold(ready())).toBeNull();
  });

  test('hasOwnerHold sees an owner hold even beside a foreign note', () => {
    expect(hasOwnerHold(ready({ notes: 'another lane: in-progress:x; awaiting-user: PD-1 hold' }), [])).toBe(true);
    expect(hasOwnerHold(ready({ notes: 'another session: s1; awaiting-user: PD-1 hold' }), [])).toBe(true);
    expect(hasOwnerHold(ready({ notes: 'open PR: other/branch; awaiting-user: PD-1 hold' }), [])).toBe(true);
    expect(hasOwnerHold(ready({ notes: 'another lane: in-progress:x', labels: ['wait'] }), ['wait'])).toBe(true);
    expect(hasOwnerHold(ready({ notes: 'another lane: in-progress:x' }), [])).toBe(false);
    expect(hasOwnerHold(ready({ labels: ['needs-owner'] }), [])).toBe(false);
  });
});

describe('heldOf', () => {
  test('lists held drain entries and held ready entries by issue number with their reason', () => {
    const issues = {
      '3': ready({ notes: 'awaiting-user-clarification' }),
      '4': ready({ labels: ['needs-owner'] }),
      '7': openPr({ dispatch: { receipt_id: 'r', role: 'implementer', step: 'review', at: 't' } }),
      '5': openPr({ notes: 'delivered-at-LGTM (leave-open)', ...facts('LGTM') }),
      '6': openPr(facts('LGTM')),
      '8': ready(),
    } as Record<string, QueueIssue>;
    expect(heldOf(issues)).toEqual([
      { issue: 3, reason: 'owner' },
      { issue: 4, reason: 'owner' },
      { issue: 5, reason: 'owner-merge' },
      { issue: 7, reason: 'running' },
    ]);
  });
});

describe('ready entries behind a gate', () => {
  test('a ready entry with an owner note is neither ordered nor selected, and is listed as held', () => {
    const issues = { '1': ready({ notes: 'awaiting-user-clarification', pareto: p(10, 1) }), '2': ready({ pareto: p(2, 9) }) } as Record<string, QueueIssue>;
    expect(orderReady(issues)).toEqual([2]);
    expect(spawn(issues, 4)).toEqual([2]);
    expect(heldOf(issues)).toEqual([{ issue: 1, reason: 'owner' }]);
  });

  test('a ready entry carrying needs-owner (or custom ownerGateLabel) is held as owner and never scheduled', () => {
    const issues = {
      '1': ready({ labels: ['blackhole/backlog', 'needs-owner'], pareto: p(10, 1) }),
      '2': ready({ labels: ['blackhole/backlog'], pareto: p(5, 5) }),
    } as Record<string, QueueIssue>;
    expect(orderReady(issues)).toEqual([2]);
    const plan = planWave({ campaigns: [{ repo: 'r', issues }], parallelMax: 4 });
    expect(plan.units.map((u) => u.issue)).toEqual([2]);
    expect(plan.held).toEqual([{ id: 'r#1', issue: 1, reason: 'owner' }]);

    const customIssues = {
      '1': ready({ labels: ['gate:pending'], pareto: p(10, 1) }),
      '2': ready({ labels: ['needs-owner'], pareto: p(5, 5) }),
    } as Record<string, QueueIssue>;
    const customPlan = planWave({ campaigns: [{ repo: 'r', issues: customIssues, ownerGateLabel: 'gate:pending' }], parallelMax: 4 });
    expect(customPlan.units.map((u) => u.issue)).toEqual([2]);
    expect(customPlan.held).toEqual([{ id: 'r#1', issue: 1, reason: 'owner' }]);
  });
});

describe('merge actions', () => {
  test('an LGTM PR is a merge-gate action that takes no batch slot', () => {
    const issues = { '1': openPr(facts('LGTM')), '2': ready({ pareto: p(5, 5) }) } as Record<string, QueueIssue>;
    expect(drainStep(issues['1'])).toEqual(action('merge-gate'));
    expect(orderReady(issues)).toEqual([1, 2]);
    expect(spawn(issues, 4)).toEqual([2]);
  });

  test('actions follow the merge order: a stacked parent before its higher-Pareto child', () => {
    const issues = {
      '1': openPr({ pr: 11, stacked_on: 2, pareto: p(10, 1), ...facts('LGTM') }),
      '2': openPr({ pr: 12, pareto: p(2, 9), ...facts('LGTM') }),
    } as Record<string, QueueIssue>;
    expect(orderReady(issues)).toEqual([2, 1]);
  });
});

describe('dependency hold', () => {
  test('a ready issue behind an unmet dependency is not selected even when wave 0 is empty', () => {
    const issues = {
      '1': { status: 'in-flight', phase: 'implement' },
      '2': ready({ depends_on: [1], pareto: p(10, 1) }),
    } as Record<string, QueueIssue>;
    expect(orderReady(issues)).toEqual([2]);
    expect(spawn(issues, 4)).toEqual([]);
  });

  test('a merged dependency releases the issue', () => {
    const issues = { '1': { status: 'merged' }, '2': ready({ depends_on: [1], pareto: p(5, 5) }) } as Record<string, QueueIssue>;
    expect(spawn(issues, 4)).toEqual([2]);
  });
});

describe('drain-first', () => {
  const fresh = ready({ pareto: p(10, 1) }); // priority 100
  test.each([
    ['BLOCK', { status: 'in-flight', phase: 'implement', pr: 40, pareto: p(2, 9) }],
    ['DIRTY', { status: 'blocked', pr: 41, notes: 'merge-conflict-semantic:a.ts', pareto: p(2, 9) }],
    ['red CI / review pending', { status: 'in-flight', phase: 'review', pr: 42, pareto: p(2, 9) }],
  ] as const)('%s open PR ranks before a higher-Pareto ready issue', (_kind, drain) => {
    const issues = { '1': drain, '2': fresh } as Record<string, QueueIssue>;
    expect(orderReady(issues)).toEqual([1, 2]);
    expect(spawn(issues, 1)).toEqual([1]);
    expect(spawn(issues, 2)).toEqual([1, 2]);
  });

  test('a pin on a new ready issue does not leapfrog a drain PR', () => {
    const issues = {
      '1': { status: 'in-flight', phase: 'review', pr: 50, pareto: p(2, 9) },
      '2': fresh,
    } as Record<string, QueueIssue>;
    expect(spawn(issues, 2, [2])).toEqual([1, 2]);
  });

  test('a wave-1 drain PR ranks before a wave-0 new issue and takes a batch slot', () => {
    const issues = {
      '1': fresh,
      '2': { status: 'in-flight', phase: 'review', pr: 60, pareto: p(2, 9), depends_on: [3] },
      '3': { status: 'in-flight', phase: 'implement' },
    } as Record<string, QueueIssue>;
    expect(orderReady(issues)).toEqual([2, 1]);
    expect(spawn(issues, 2)).toEqual([2, 1]);
    expect(spawn(issues, 1)).toEqual([2]);
  });

  test('delivered-at-LGTM and foreign-lane PRs are not selected over new ready issues', () => {
    const issues = {
      '1': { status: 'in-flight', phase: 'review', pr: 70, notes: 'delivered-at-LGTM (leave-open)', pareto: p(2, 9) },
      '2': { status: 'blocked', pr: 71, notes: 'another lane: in-progress:antigravity', pareto: p(2, 9) },
      '3': fresh,
    } as Record<string, QueueIssue>;
    expect(orderReady(issues)).toEqual([3]);
    expect(spawn(issues, 2)).toEqual([3]);
    expect(heldOf(issues)).toEqual([{ issue: 1, reason: 'owner-merge' }, { issue: 2, reason: 'foreign' }]);
  });

  test('two drain PRs follow Pareto, then a pin, inside the drain group; drain-only queues still select', () => {
    const issues = {
      '1': { status: 'in-flight', phase: 'review', pr: 80, pareto: p(2, 9) },
      '2': { status: 'blocked', pr: 81, notes: 'merge-conflict-semantic:a.ts', pareto: p(8, 3) },
    } as Record<string, QueueIssue>;
    expect(orderReady(issues)).toEqual([2, 1]);
    expect(spawn(issues, 2)).toEqual([2, 1]);
    expect(spawn(issues, 2, [1])).toEqual([1, 2]);
  });
});

const pace = (verdict: PaceGateVerdict['verdict']): PaceGateVerdict => ({ verdict, reasons: [], wake_at: null });
const usage = (verdict: UsageVerdictName, workers = 4): UsageVerdict => ({ verdict, workers, reasons: [], wake_at: null, hours_to_reset: null, weekly_fit: null });
const resource = (verdict: ResourceGateVerdict['verdict'], batch_size = 4): ResourceGateVerdict => ({ verdict, batch_size, reasons: [] });
const ghBudget = (verdict: string) => ({ verdict, reset: null }) as unknown as NonNullable<WaveInput['ghBudget']>;
const gates = { pace: pace('ok'), usage: usage('GO'), resource: resource('go') };
const wave = (issues: Record<string, QueueIssue>, over: Partial<WaveInput> = {}) =>
  planWave({ campaigns: [{ repo: 'r', issues }], parallelMax: 4, ...over });
const nums = (xs: Array<{ issue: number }>) => xs.map((x) => x.issue);
const reasonOf = (plan: ReturnType<typeof wave>, issue: number) => plan.held.find((h) => h.issue === issue)?.reason;
const detailOf = (plan: ReturnType<typeof wave>, issue: number) => plan.held.find((h) => h.issue === issue)?.detail;
const promote = () => openPr({ notes: 'artifact-unpromoted', ...facts('LGTM') });
const fresh = (n: number, extra: QueueIssue = {}) => ready({ pareto: p(n, 1), ...extra });

describe('one pull request that closes several issues', () => {
  const shared = (extra: QueueIssue = {}) => openPr({ pr: 50, ...extra });

  test('gives one worker unit; the other issues are grouped under it', () => {
    const plan = wave({ '1': shared(facts('NEEDS_CHANGES')), '2': shared(facts('NEEDS_CHANGES')), '3': fresh(5) }, gates);
    expect(plan.units.map((u) => [u.issue, u.step])).toEqual([[1, 'fix-round'], [3, 'plan']]);
    expect(reasonOf(plan, 2)).toBe('grouped');
    expect(detailOf(plan, 2)).toEqual(['r#1']);
  });

  test('a batch with that unit next to new work is drain-first; one without it is not', () => {
    const issues = { '1': shared(facts('NEEDS_CHANGES')), '2': shared(facts('NEEDS_CHANGES')), '3': fresh(5) };
    expect(checkBatch(issues, [1, 3])).toMatchObject({ ok: true, skipped: [] });
    expect(checkBatch(issues, [3])).toMatchObject({ ok: false, skipped: [1] });
  });

  test('gives one merge action', () => {
    const plan = wave({ '1': shared(facts('LGTM')), '2': shared(facts('LGTM')) });
    expect(plan.actions.map((a) => [a.issue, a.action])).toEqual([[1, 'merge-gate']]);
    expect(reasonOf(plan, 2)).toBe('grouped');
  });

  test('a note on one entry decides for the pull request, whichever entry has it', () => {
    const red = shared({ notes: 'ci-red', ...facts('LGTM') });
    const green = shared(facts('LGTM'));
    for (const [issues, lead] of [[{ '1': red, '2': green }, 1], [{ '1': green, '2': red }, 2]] as const) {
      const plan = wave(issues, gates);
      expect(plan.actions).toEqual([]);
      expect(plan.units.map((u) => [u.issue, u.step])).toEqual([[lead, 'ci-fix']]);
    }
  });

  test('waits for the worker another of its issues already has', () => {
    const issues = { '1': shared({ dispatch: { at: '2026-12-24T00:00:00Z' }, ...facts('NEEDS_CHANGES') } as QueueIssue), '2': shared(facts('NEEDS_CHANGES')), '3': fresh(5) };
    const plan = wave(issues, gates);
    expect(nums(plan.units)).toEqual([3]);
    expect(detailOf(plan, 2)).toEqual(['r#1']);
    expect(checkBatch(issues, [3]).ok).toBe(true);
  });

  test('each issue without a route is still routed', () => {
    const { route: _none, ...bare } = shared(facts('LGTM'));
    expect(wave({ '1': bare, '2': bare }, gates).units.map((u) => [u.issue, u.step])).toEqual([[1, 'router'], [2, 'router']]);
  });

  test('two pull requests stay two units', () => {
    expect(nums(wave({ '1': shared(), '2': openPr({ pr: 51 }) }, gates).units)).toEqual([1, 2]);
  });

  const approved: QueueIssue = { last_review: { status: 'approved', head_sha: 'a', at: 't' } };
  const both = (a: QueueIssue, b: QueueIssue): Array<[Record<string, QueueIssue>, number, number]> => [[{ '1': a, '2': b }, 1, 2], [{ '1': b, '2': a }, 2, 1]];

  test.each<[string, QueueIssue, string]>([
    ['merge_hold', { ...approved, merge_hold: true }, 'owner-merge'],
    ['an awaiting-user note', { ...approved, notes: 'awaiting-user: CI fix rounds exhausted' }, 'owner'],
    ['a needs-owner note', { ...approved, notes: 'needs-owner: workflow file' }, 'owner-merge'],
    ['a block only the owner clears', { ...approved, status: 'blocked', notes: 'awaiting-owner' }, 'owner'],
    ['a rethink verdict', { last_review: { status: 'rethink', head_sha: 'a', at: 't' } }, 'owner'],
  ])('%s on one entry holds the merge for the pull request, whichever entry has it', (_name, extra, reason) => {
    for (const [issues, holder, other] of both(shared(extra), shared(approved))) {
      const plan = wave(issues, gates);
      expect(plan.actions).toEqual([]);
      expect(plan.units).toEqual([]);
      expect(reasonOf(plan, holder)).toBe(reason);
      expect(reasonOf(plan, other)).toBe('grouped');
      expect(detailOf(plan, other)).toEqual([`r#${holder}`]);
    }
  });

  test('merge_hold on one entry stops the merge alone: a red pull request still gets its fix round', () => {
    for (const [issues, , red] of both(shared({ ...approved, merge_hold: true }), shared({ ...approved, notes: 'ci-red' }))) {
      expect(wave(issues, gates).units.map((u) => [u.issue, u.step])).toEqual([[red, 'ci-fix']]);
    }
  });

  test('an owner hold on one entry stops every step, and the held pull request does not block new work', () => {
    for (const [issues] of both(shared({ notes: 'awaiting-user: scope' }), shared({ ...approved, notes: 'ci-red' }))) {
      const all = { ...issues, '3': fresh(5) };
      expect(nums(wave(all, gates).units)).toEqual([3]);
      expect(checkBatch(all, [3])).toMatchObject({ ok: true, skipped: [] });
    }
  });

  test('a trunk wait on one entry stops every step of the pull request, whichever entry has it', () => {
    const steps: QueueIssue[] = [approved, { ...approved, notes: 'ci-red' }, facts('NEEDS_CHANGES'), {}];
    for (const step of steps) {
      for (const [issues, holder, other] of both(shared({ ...approved, status: 'blocked', notes: 'waiting-on-trunk-fix #9' }), shared(step))) {
        const plan = wave({ ...issues, '3': fresh(5) }, gates);
        expect(plan.actions).toEqual([]);
        expect(nums(plan.units)).toEqual([3]);
        expect(reasonOf(plan, holder)).toBe('trunk-fix');
        expect(detailOf(plan, other)).toEqual([`r#${holder}`]);
        expect(checkBatch({ ...issues, '3': fresh(5) }, [3])).toMatchObject({ ok: true, skipped: [] });
      }
    }
  });

  const waiting = { ...approved, ...watch('awaiting-ci', 50) };

  test.each<[string, QueueIssue, string]>([
    ['a CI wait', waiting, 'awaiting-ci'],
    ['a stuck CI wait', { ...waiting, ci_watch: { ...waiting.ci_watch!, stuck: true } }, 'owner'],
  ])('%s on one entry holds back the merge and no earlier step', (_name, waits, reason) => {
    for (const [issues, holder, other] of both(shared(waits), shared(approved))) {
      const plan = wave(issues, gates);
      expect(plan.actions).toEqual([]);
      expect(reasonOf(plan, holder)).toBe(reason);
      expect(detailOf(plan, other)).toEqual([`r#${holder}`]);
    }
    for (const [issues, , open] of both(shared(waits), shared({ ...approved, notes: 'ci-red' }))) {
      expect(wave(issues, gates).units.map((u) => [u.issue, u.step])).toEqual([[open, 'ci-fix']]);
    }
  });

  test('a CI wait read on another pull request holds nothing', () => {
    for (const [issues] of both(shared({ ...approved, ...watch('awaiting-ci', 49) }), shared(approved))) {
      expect(wave(issues, gates).actions.map((a) => a.action)).toEqual(['merge-gate']);
    }
  });

  test.each<[string, QueueIssue]>([
    ['another lane', { notes: 'another lane: cursor' }],
    ['another session', { notes: 'another session: s2' }],
    ['a pull request the forge could not read', facts('LGTM', true, 'unknown')],
  ])('a CI wait left on an entry the drain no longer reads (%s) holds nothing', (_name, extra) => {
    for (const [issues, , free] of both(shared({ ...waiting, ...extra }), shared({ ...approved, ...watch('ready', 50) }))) {
      expect(wave(issues, gates).actions.map((a) => [a.issue, a.action])).toEqual([[free, 'merge-gate']]);
    }
  });

  test('an issue without a route is still routed beside a trunk wait, and its own CI wait holds back the merge', () => {
    const unrouted = (extra: QueueIssue = {}): QueueIssue => ({ ...shared({ ...approved, ...extra }), route: undefined });
    for (const [issues, bare] of [
      ...both(unrouted(), shared({ ...approved, status: 'blocked', notes: 'waiting-on-trunk-fix #9' })),
      ...both(unrouted(watch('awaiting-ci', 50)), shared(approved)),
    ]) {
      const plan = wave(issues, gates);
      expect(plan.actions).toEqual([]);
      expect(plan.units.map((u) => [u.issue, u.step])).toEqual([[bare, 'router']]);
    }
  });

  test('a trunk wait for an issue of the same pull request does not make it wait for itself', () => {
    for (const [first, fix] of [[1, 2], [2, 1]]) {
      const issues = { [first]: shared({ ...approved, status: 'blocked', notes: `waiting-on-trunk-fix #${fix}` }), [fix]: shared(approved) };
      expect(wave(issues, gates).actions.map((a) => [a.issue, a.action])).toEqual([[fix, 'merge-gate']]);
    }
  });

  test('a hold of one issue alone does not reach the others', () => {
    const { route: _none, ...bare } = shared(approved);
    for (const own of [shared({ ...approved, notes: 'another lane: cursor' }), { ...bare, router_attempts: 99 }]) {
      for (const [issues, , free] of both(own, shared(approved))) {
        expect(wave(issues, gates).actions.map((a) => [a.issue, a.action])).toEqual([[free, 'merge-gate']]);
      }
    }
  });

  test('an issue is never grouped under itself: an adoption step runs whatever the verdict on its entry', () => {
    const adopted = { pr: 50, head_ref: 'x', at: 't', stage: 'plan' } as QueueIssue['adopted'];
    const plan = wave({ '1': shared({ adopted, last_review: { status: 'rethink', head_sha: 'a', at: 't' } }) }, gates);
    expect(plan.units.map((u) => [u.issue, u.step])).toEqual([[1, 'plan']]);
  });

  test('two adopted issues with a rethink do not wait for each other', () => {
    const last_review = { status: 'rethink', head_sha: 'a', at: 't' } as const;
    const adopted = (stage: string) => shared({ last_review, adopted: { pr: 50, head_ref: 'x', at: 't', stage } as QueueIssue['adopted'] });
    expect(wave({ '1': adopted('plan'), '2': adopted('plan') }, gates).units.map((u) => [u.issue, u.step])).toEqual([[1, 'plan']]);
    for (const [issues, , open] of both(adopted('carry'), shared())) {
      expect(wave(issues, gates).units.map((u) => [u.issue, u.step])).toEqual([[open, 'review']]);
    }
  });

  test('an adopted issue is held when another issue of the pull request shows the rethink to the owner', () => {
    const last_review = { status: 'rethink', head_sha: 'a', at: 't' } as const;
    const adopted = shared({ last_review, adopted: { pr: 50, head_ref: 'x', at: 't', stage: 'plan' } as QueueIssue['adopted'] });
    for (const [issues, , holder] of both(adopted, shared({ last_review }))) {
      const plan = wave(issues, gates);
      expect(plan.units).toEqual([]);
      expect(reasonOf(plan, holder)).toBe('owner');
    }
  });

  test('a finished issue of the pull request holds nothing', () => {
    expect(nums(wave({ '1': shared({ status: 'merged', merge_hold: true }), '2': shared(approved) }, gates).actions)).toEqual([2]);
  });
});

describe('planWave gh-budget verdict', () => {
  const queue = () => ({ '1': openPr(facts('LGTM')), '2': fresh(5), '3': fresh(6) });
  const baseline = () => wave(queue(), gates);

  test('back-off caps slots to one while parallelMax is four', () => {
    const plan = wave(queue(), { ...gates, ghBudget: ghBudget('back-off') });
    expect(plan.slots).toBe(1);
    expect(plan.pause).toBe(false);
    expect(plan.units).toHaveLength(1);
  });

  test('stop pauses with zero slots and keeps the merge actions', () => {
    const plan = wave(queue(), { ...gates, ghBudget: ghBudget('stop') });
    expect(plan).toMatchObject({ slots: 0, pause: true, idle: false, units: [] });
    expect(nums(plan.actions)).toEqual([1]);
  });

  test.each(['ok', 'unavailable'])('%s leaves the plan equal to the no-flag plan', (verdict) => {
    expect(wave(queue(), { ...gates, ghBudget: ghBudget(verdict) })).toEqual(baseline());
  });

  test('no ghBudget never lists gh-budget as a missing gate', () => {
    const heavy = { '1': fresh(9, { phase: 'implement' }) };
    expect(wave(heavy).missingGates).toEqual(['pace', 'usage', 'resource']);
    expect(wave(heavy, { ghBudget: ghBudget('ok') }).missingGates).toEqual(['pace', 'usage', 'resource']);
  });
});

describe('planWave gates', () => {
  test('defer with one slot: the light drain takes it and the new unit waits', () => {
    const plan = wave({ '1': promote(), '2': fresh(5) }, { parallelMax: 1, ...gates, resource: resource('defer', 0) });
    expect(nums(plan.units)).toEqual([1]);
    expect(plan.lightOnly).toBe(true);
    expect(reasonOf(plan, 2)).toBe('no-slot');
  });

  test('defer with two slots: a light new unit fills the second slot', () => {
    const plan = wave({ '1': promote(), '2': fresh(5) }, { parallelMax: 2, ...gates, resource: resource('defer', 0) });
    expect(nums(plan.units)).toEqual([1, 2]);
    expect(plan.units[1]).toMatchObject({ kind: 'new', step: 'plan', weight: 'light' });
  });

  test('a PR parked on a pending owner decision gets no unit', () => {
    const plan = wave({ '1': openPr({ notes: PARK_REASON }), '2': fresh(5) });
    expect(nums(plan.units)).toEqual([2]);
    expect(reasonOf(plan, 1)).toBe('owner');
  });

  test('a PR held with a needs-owner note gets no unit and does not block checkBatch', () => {
    const issues = {
      '1': openPr({ status: 'blocked', notes: 'needs-owner: modifies .github/workflows/verify.yml — workflow owner gate' }),
      '2': fresh(5),
    };
    const plan = wave(issues);
    expect(nums(plan.units)).toEqual([2]);
    expect(reasonOf(plan, 1)).toBe('owner-merge');
    expect(checkBatch(issues, [2])).toEqual({ ok: true, offenders: [2], skipped: [] });
  });

  test('every drain entry held: new units fill the slots', () => {
    const plan = wave({ '1': openPr({ notes: 'awaiting-user-clarification' }), '2': fresh(5), '3': fresh(6) });
    expect(nums(plan.units)).toEqual([3, 2]);
    expect(reasonOf(plan, 1)).toBe('owner');
  });

  test.each([
    ['pace STOP-NEW', { pace: pace('STOP-NEW') }],
    ['usage NO-SPAWN', { usage: usage('NO-SPAWN') }],
    ['usage STOP-CAMPAIGN', { usage: usage('STOP-CAMPAIGN') }],
  ] as const)('%s: no slots, a merge action is still listed', (_name, over) => {
    const plan = wave({ '1': openPr(facts('LGTM')), '2': fresh(5) }, { ...gates, ...over });
    expect(plan).toMatchObject({ slots: 0, pause: true, idle: false });
    expect(nums(plan.actions)).toEqual([1]);
    expect(plan.units).toEqual([]);
  });

  test('NO-NEW-STARTS plans a continuing unit and holds the new one', () => {
    const issues = { '1': fresh(9), '2': fresh(5, { phase: 'implement' }) };
    const plan = wave(issues, { ...gates, usage: usage('NO-NEW-STARTS') });
    expect(plan.noNewStarts).toBe(true);
    expect(plan.units.map((u) => [u.issue, u.kind])).toEqual([[2, 'continue']]);
    expect(reasonOf(plan, 1)).toBe('no-new-starts');
  });

  test('THROTTLE allows one slot; usage workers cut the pool', () => {
    const issues = { '1': fresh(9), '2': fresh(8), '3': fresh(7) };
    expect(wave(issues, { ...gates, pace: pace('THROTTLE') }).slots).toBe(1);
    expect(wave(issues, { ...gates, usage: usage('GO', 2) }).slots).toBe(2);
    expect(wave(issues, { ...gates, pace: pace('ok') }).slots).toBe(4);
  });

  test('live dispatch stamps are subtracted from the slot pool', () => {
    const stamp = { receipt_id: 'r', role: 'planner', step: 'plan', at: 't' };
    const issues = { '9': { status: 'in-flight', dispatch: stamp } as QueueIssue, '1': fresh(9), '2': fresh(8), '3': fresh(7) };
    const plan = wave(issues, { parallelMax: 3 });
    expect(plan.slots).toBe(2);
    expect(nums(plan.units)).toEqual([1, 2]);
    expect(reasonOf(plan, 9)).toBe('running');
  });

  test.each([
    ['merged, stamped', 'merged', true],
    ['closed, stamped', 'closed', true],
    ['merged, unstamped', 'merged', false],
    ['closed, unstamped', 'closed', false],
  ] as const)('a %s entry holds no new unit and takes no slot', (_kind, status, stamped) => {
    const stamp = { receipt_id: 'r', role: 'implementer', step: 'implement', at: 't' };
    const done = { status, phase: 'done', touch_paths: ['scripts/**'], migration_slot: true, ...(stamped ? { dispatch: stamp } : {}) } as QueueIssue;
    const next = fresh(9, { touch_paths: ['scripts/lib/x.ts'], migration_slot: true });
    const plan = wave({ '9': done, '1': next }, { parallelMax: 1 });
    expect(nums(plan.units)).toEqual([1]);
    expect(plan.slots).toBe(1);
    expect(plan.held.some((h) => ['overlap', 'migration-slot', 'hot-file'].includes(h.reason))).toBe(false);
  });

  test('test_slots is the slot count capped by the resource batch size; extra heavy units are deferred', () => {
    const issues = { '1': fresh(9, { phase: 'implement' }), '2': fresh(8, { phase: 'implement' }) };
    const plan = wave(issues, { ...gates, resource: resource('degrade', 1) });
    expect(plan).toMatchObject({ slots: 4, testSlots: 1, lightOnly: false });
    expect(nums(plan.units)).toEqual([1]);
    expect(plan.deferred).toEqual([{ id: 'r#2', issue: 2, step: 'implement', reason: 'test-slots' }]);
  });

  test('a heavy step is deferred, never admitted, while the resource gate defers', () => {
    const plan = wave({ '1': fresh(9, { phase: 'implement' }), '2': fresh(5) }, { ...gates, resource: resource('defer', 0) });
    expect(nums(plan.units)).toEqual([2]);
    expect(plan.deferred).toEqual([{ id: 'r#1', issue: 1, step: 'implement', reason: 'resource-defer' }]);
  });

  test('missing gates are named only when a heavy candidate exists', () => {
    expect(wave({ '1': fresh(9, { phase: 'implement' }) }).missingGates).toEqual(['pace', 'usage', 'resource']);
    expect(wave({ '1': fresh(9, { phase: 'implement' }) }, { pace: pace('ok') }).missingGates).toEqual(['usage', 'resource']);
    expect(wave({ '1': fresh(9) }).missingGates).toEqual([]);
  });
});

describe('planWave fill order and holds', () => {
  test('actions first, then drain, continuing and new units, each group in Pareto order', () => {
    const issues = {
      '1': fresh(5),
      '2': fresh(2, { phase: 'implement' }),
      '3': openPr({ pareto: p(1, 9), ...facts(null) }),
      '4': openPr({ pr: 11, ...facts('LGTM') }),
      '5': fresh(10),
    };
    const plan = wave(issues, { ...gates });
    expect(nums(plan.actions)).toEqual([4]);
    expect(plan.units.map((u) => [u.issue, u.kind])).toEqual([[3, 'drain'], [2, 'continue'], [5, 'new'], [1, 'new']]);
  });

  test('a unit carries its chain and the step at its phase', () => {
    const plan = wave({ '1': fresh(5, { route: { needs_design: true } }) });
    expect(plan.units[0]).toMatchObject({ id: 'r#1', step: 'design', chain: ['design', 'plan', 'implement', 'review'] });
  });

  test('overlapping touch_paths hold the later unit; a live stamped issue counts', () => {
    const a = fresh(9, { touch_paths: ['src/a/**'] });
    const b = fresh(8, { touch_paths: ['src/a/b/**'] });
    const stamp = { receipt_id: 'r', role: 'implementer', step: 'implement', at: 't' };
    expect(reasonOf(wave({ '1': a, '2': b }), 2)).toBe('overlap');
    const live = { status: 'in-flight', dispatch: stamp, touch_paths: ['src/a/**'] } as QueueIssue;
    expect(reasonOf(wave({ '3': live, '2': b }), 2)).toBe('overlap');
    expect(detailOf(wave({ '1': a, '2': b }), 2)).toEqual(['r#1']);
    expect(detailOf(wave({ '3': live, '2': b }), 2)).toEqual(['r#3']);
    expect(nums(wave({ '1': a, '2': fresh(8, { touch_paths: ['docs/**'] }) }).units)).toEqual([1, 2]);
  });

  test('a second migration_slot unit is held', () => {
    const plan = wave({ '1': fresh(9, { migration_slot: true }), '2': fresh(8, { migration_slot: true }) });
    expect(nums(plan.units)).toEqual([1]);
    expect(reasonOf(plan, 2)).toBe('migration-slot');
    expect(detailOf(plan, 2)).toEqual(['r#1']);
  });

  test('only the first unit whose globs match a hot file starts; the second is held', () => {
    const issues = { '1': fresh(9, { touch_paths: ['*.ts'] }), '2': fresh(8, { touch_paths: ['x.*'] }) };
    const plan = planWave({ campaigns: [{ repo: 'r', issues, hotFiles: ['x.ts'] }], parallelMax: 4 });
    expect(nums(plan.units)).toEqual([1]);
    expect(reasonOf(plan, 2)).toBe('hot-file');
    expect(detailOf(plan, 2)).toEqual(['r#1']);
  });

  test('an unmet dependency, a missing score and a park flag each hold with their reason', () => {
    const issues = {
      '1': { status: 'in-flight', phase: 'implement' } as QueueIssue,
      '2': fresh(9, { depends_on: [1] }),
      '3': ready(),
      '4': fresh(9, { route: { needs_clarification: true } }),
    };
    const plan = wave(issues);
    expect([reasonOf(plan, 2), reasonOf(plan, 3), reasonOf(plan, 4)]).toEqual(['unmet-dependency', 'unscored', 'park']);
    expect(plan.units).toEqual([]);
  });

  test('the dispatch verdict is asked only for an implement step; a refusal holds with its reasons', () => {
    const asked: number[] = [];
    const verdictFor = (_repo: string, issue: number) => {
      asked.push(issue);
      return { ok: false, reasons: ['route "plan" has no staged manifest entry'] };
    };
    const issues = { '1': fresh(9), '2': fresh(8, { phase: 'implement' }) };
    const plan = wave(issues, { ...gates, verdictFor });
    expect(asked).toEqual([2]);
    expect(nums(plan.units)).toEqual([1]);
    expect(plan.held.find((h) => h.issue === 2)).toMatchObject({ reason: 'dispatch-refused', detail: ['route "plan" has no staged manifest entry'] });
  });

  test('idle: slots are open and nothing is spawnable', () => {
    const plan = wave({ '1': ready() });
    expect(plan).toMatchObject({ idle: true, units: [], slots: 4 });
    expect(reasonOf(plan, 1)).toBe('unscored');
  });
});

describe('drainStep last_review fallback', () => {
  const review = (status: 'approved' | 'changes_requested' | 'rethink') => ({ last_review: { status, head_sha: 'abc', at: '2026-12-11T00:00:00.000Z' } }) as QueueIssue;

  test('changes_requested with no label verdict plans a fix-round', () => {
    expect(drainStep(openPr({ ...review('changes_requested'), ...facts(null) }))).toEqual(worker('fix-round', 'heavy'));
    expect(drainStep(openPr(review('changes_requested')))).toEqual(worker('fix-round', 'heavy'));
  });
  test('an ai-review label verdict wins over last_review', () => {
    expect(drainStep(openPr({ ...review('changes_requested'), ...facts('LGTM') }))).toEqual(action('merge-gate'));
    expect(drainStep(openPr({ ...review('rethink'), ...facts('LGTM') }))).toEqual(action('merge-gate'));
  });
  test('approved reads as LGTM, rethink is held for the owner, absent last_review still reviews', () => {
    expect(drainStep(openPr({ ...review('approved'), ...facts(null) }))).toEqual(action('merge-gate'));
    expect(drainStep(openPr({ ...review('approved'), notes: 'ci-red' }))).toEqual(worker('ci-fix', 'heavy'));
    expect(drainStep(openPr({ ...review('rethink'), ...facts(null) }))).toEqual(held('owner'));
    expect(drainStep(openPr(facts(null)))).toEqual(worker('review', 'light'));
  });
  test('planWave plans the fix-round and checkBatch accepts it', () => {
    const issues = { '5': openPr({ ...review('changes_requested'), ...facts(null) }), '1': { status: 'ready' } } as never;
    const plan = planWave({ campaigns: [{ repo: 'r', issues }], parallelMax: 4 });
    expect(plan.units.find((u) => u.issue === 5)?.step).toBe('fix-round');
    expect(checkBatch(issues, [5]).ok).toBe(true);
    expect(checkBatch(issues, [1]).ok).toBe(false);
  });
});

describe('checkBatch', () => {
  const open = (verdict: string, extra: object = {}) => ({ status: 'in-flight', pr: 9, route: {}, pr_facts: { state: 'open', verdict, mergeable: true }, ...extra });
  const issues = (drain: object) => ({ '1': { status: 'ready' }, '2': { status: 'ready' }, '5': drain }) as never;

  test('refuses a new issue while a spawnable drain item is left out, naming both', () => {
    expect(checkBatch(issues(open('NEEDS_CHANGES')), [1, 2])).toEqual({ ok: false, offenders: [1, 2], skipped: [5] });
  });
  test('accepts a batch that includes the drain item, or one with no spawnable drain item', () => {
    expect(checkBatch(issues(open('NEEDS_CHANGES')), [5, 1]).ok).toBe(true);
    expect(checkBatch(issues(open('LGTM')), [1]).ok).toBe(true);
  });
  test('a drain item that a live peer holds is not left out', () => {
    expect(checkBatch(issues(open('NEEDS_CHANGES')), [1], false, { '5': 'sess_peer' })).toEqual({ ok: true, offenders: [1], skipped: [] });
  });
  test('light-only: a heavy drain step does not count, a light one does', () => {
    expect(checkBatch(issues(open('NEEDS_CHANGES')), [1], true).ok).toBe(true);
    expect(checkBatch(issues({ status: 'in-flight', pr: 9, route: {} }), [1], true)).toEqual({ ok: false, offenders: [1], skipped: [5] });
  });
  test('an entry whose PR merged or closed is not a drain item after sync', () => {
    expect(checkBatch(issues(open('NEEDS_CHANGES', { pr_facts: { state: 'merged', verdict: 'NEEDS_CHANGES' } })), [1]).ok).toBe(true);
    expect(checkBatch(issues({ status: 'merged', pr: 9 }), [1]).ok).toBe(true);
  });
});

describe('planWave grouping', () => {
  const milestone: PrSizing = { ...PR_SIZING_DEFAULTS, mode: 'milestone', consumer_gate_ready: true, ac_tag_pattern: 'x' };
  const related = (extra: QueueIssue = {}) => ready({ pareto: p(8, 5), ac_count: 2, size: 'size:s', epic_parent: 10, touch_paths: ['scripts/lib/**'], ...extra });
  const issues = (): Record<string, QueueIssue> => ({ '1': related(), '2': related() });
  const wave = (sizing: PrSizing, slots = 4) => planWave({ campaigns: [{ repo: 'r', issues: issues() }], parallelMax: slots, sizing });

  test('in effective milestone mode two grouped issues are one unit in one slot, keyed by the lead', () => {
    const plan = wave(milestone, 1);
    expect(plan.units.map((u) => [u.id, u.members])).toEqual([['r#1', [1, 2]]]);
    expect(plan.held).toEqual([{ id: 'r#2', issue: 2, reason: 'grouped', detail: ['r#1'] }]);
    expect(plan.held.some((h) => h.reason === 'no-slot')).toBe(false);
  });

  test('in effective issue mode the same issues are two units, one slot each (touch-path overlap holds the second)', () => {
    const issueMode: PrSizing = { ...milestone, consumer_gate_ready: false };
    const plan = wave(issueMode);
    expect(plan.units.map((u) => [u.id, u.members])).toEqual([['r#1', undefined]]);
    expect(plan.held).toEqual([{ id: 'r#2', issue: 2, reason: 'overlap', detail: ['r#1'] }]);
    const noOverlap = planWave({ campaigns: [{ repo: 'r', issues: { '1': related({ touch_paths: ['a/x'] }), '2': related({ touch_paths: ['b/y'] }) } }], parallelMax: 4, sizing: issueMode });
    expect(noOverlap.units.map((u) => u.id)).toEqual(['r#1', 'r#2']);
  });

  test('a group claims the union of its members touch paths against later units', () => {
    const three = { '1': related({ touch_paths: ['scripts/lib/**'] }), '2': related({ touch_paths: ['src/**'] }), '3': related({ epic_parent: 99, touch_paths: ['src/**'] }) };
    const plan = planWave({ campaigns: [{ repo: 'r', issues: three }], parallelMax: 4, sizing: milestone });
    expect(plan.units.map((u) => u.id)).toEqual(['r#1']);
    expect(plan.held.find((h) => h.id === 'r#3')?.reason).toBe('overlap');
  });

  test('disjoint groups fill parallel slots up to compute', () => {
    const lots = {
      '1': related({ epic_parent: 10, touch_paths: ['scripts/a.ts'] }),
      '2': related({ epic_parent: 10, touch_paths: ['scripts/b.ts'] }),
      '3': related({ epic_parent: 20, touch_paths: ['src/a.ts'] }),
      '4': related({ epic_parent: 20, touch_paths: ['src/b.ts'] }),
    };
    const plan = planWave({ campaigns: [{ repo: 'r', issues: lots }], parallelMax: 2, sizing: milestone });
    expect(plan.units.map((u) => u.members ?? [u.issue])).toEqual([[1, 2], [3, 4]]);
  });

  test('a proposed group reads the protected zones of its own campaign', () => {
    const small = () => ({ '1': related({ touch_paths: ['a/x.ts'] }), '2': related({ touch_paths: ['db/u.ts'] }) });
    const plan = (sizing: PrSizing, soloPaths?: string[]) => planWave({ campaigns: [{ repo: 'r', issues: small(), soloPaths }], parallelMax: 4, sizing }).units.map((u) => u.members ?? [u.issue]);
    const zoned = { ...milestone, solo_paths: ['db/**'] };
    expect(plan(milestone)).toEqual([[1, 2]]);
    expect(plan(milestone, ['db/**'])).toEqual([[1], [2]]);
    expect(plan(zoned)).toEqual([[1], [2]]);
    expect(plan(zoned, [])).toEqual([[1, 2]]);
  });

  test('without sizing nothing is grouped', () => {
    expect(planWave({ campaigns: [{ repo: 'r', issues: issues() }], parallelMax: 4 }).units.every((u) => u.members === undefined)).toBe(true);
  });

  test('milestone-mode grouping separates issues with different execution chains while grouping same-chain siblings', () => {
    const mixed = {
      '1': related({ route: { task_type: 'docs' }, touch_paths: ['docs/a.md'] }),
      '2': related({ route: {}, touch_paths: ['src/b.ts'] }),
      '3': related({ route: {}, touch_paths: ['src/c.ts'] }),
    };
    const plan = planWave({ campaigns: [{ repo: 'r', issues: mixed }], parallelMax: 4, sizing: milestone });
    const docsUnit = plan.units.find((u) => u.issue === 1);
    const codeUnit = plan.units.find((u) => u.issue === 2);
    expect(docsUnit?.chain).toContain('implement-docs');
    expect(docsUnit?.members).toBeUndefined();
    expect(codeUnit?.chain).toContain('implement');
    expect(codeUnit?.members).toEqual([2, 3]);
    expect(plan.held).toEqual([{ id: 'r#3', issue: 3, reason: 'grouped', detail: ['r#2'] }]);

    const overlapping = {
      '10': related({ route: { task_type: 'docs' }, touch_paths: ['src/foo.ts'] }),
      '11': related({ route: {}, touch_paths: ['src/foo.ts'] }),
    };
    const overlapPlan = planWave({ campaigns: [{ repo: 'r', issues: overlapping }], parallelMax: 4, sizing: milestone });
    expect(overlapPlan.units.map((u) => [u.id, u.members])).toEqual([['r#10', undefined]]);
    expect(overlapPlan.held).toEqual([{ id: 'r#11', issue: 11, reason: 'overlap', detail: ['r#10'] }]);
  });
});

describe('milestone units', () => {
  const milestoneMode: PrSizing = { ...PR_SIZING_DEFAULTS, mode: 'milestone', consumer_gate_ready: true, ac_tag_pattern: 'x' };
  const item = (extra: QueueIssue = {}): QueueIssue => ready({ pareto: p(8, 5), ac_count: 2, size: 'size:s', ...extra });
  const initiatives = (over: Partial<Initiative> = {}, issues = [3, 4, 5], deps?: string[]): Record<string, Initiative> => ({
    ini: { topic: 't', status: 'active', milestones: [{ id: 'M1', issues, status: 'pending', ...(deps ? { depends_on: deps } : {}) }, { id: 'M0', issues: [], status: 'merged' }], ...over },
  });
  const plan = (issues: Record<string, QueueIssue>, ini: Record<string, Initiative> | undefined, sizing?: PrSizing, slots = 4) =>
    planWave({ campaigns: [{ repo: 'r', issues, ...(ini ? { initiatives: ini } : {}) }], parallelMax: slots, sizing });
  const three = (): Record<string, QueueIssue> => ({ '3': item(), '4': item(), '5': item() });

  test('a queue without initiatives plans as before and reports no milestone drops', () => {
    const legacy = plan(three(), undefined);
    expect(legacy.milestoneDrops).toBeUndefined();
    expect(legacy.units.map((u) => u.id)).toEqual(['r#3', 'r#4', 'r#5']);
    expect(legacy.units.every((u) => u.members === undefined)).toBe(true);
  });

  test('an eligible milestone is one unit keyed by its lowest member, in one slot', () => {
    const out = plan(three(), initiatives(), undefined, 1);
    expect(out.units.map((u) => [u.id, u.members])).toEqual([['r#3', [3, 4, 5]]]);
    expect(out.held).toEqual([
      { id: 'r#4', issue: 4, reason: 'grouped', detail: ['r#3'] },
      { id: 'r#5', issue: 5, reason: 'grouped', detail: ['r#3'] },
    ]);
    expect(out.held.some((h) => h.reason === 'no-slot')).toBe(false);
    expect(plan(three(), initiatives({}, [5, 3, 4]), undefined, 1).units).toEqual(out.units);
  });

  test('the unit forms in issue mode and in milestone mode, which pulls no outside issue into it', () => {
    const issues = { ...three(), '9': item({ epic_parent: 1, touch_paths: ['x/**'] }), '8': item({ epic_parent: 1, touch_paths: ['x/**'] }) };
    for (const sizing of [PR_SIZING_DEFAULTS, milestoneMode]) {
      const out = plan(issues, initiatives(), sizing);
      expect(out.units.find((u) => u.id === 'r#3')?.members).toEqual([3, 4, 5]);
      expect(out.units.filter((u) => u.members?.some((m) => [8, 9].includes(m) && m !== u.issue)).length).toBeLessThanOrEqual(1);
      expect(out.units.find((u) => u.id === 'r#3')?.members).not.toContain(8);
      expect(out.units.find((u) => u.id === 'r#3')?.members).not.toContain(9);
    }
  });

  describe('a member that needs a pull request of its own', () => {
    const zones: PrSizing = { ...PR_SIZING_DEFAULTS, solo_paths: ['db/**'] };
    const units = (four: QueueIssue, sizing?: PrSizing, campaign: object = {}, others: { 3?: QueueIssue; 5?: QueueIssue } = {}) => {
      const issues = { '3': item({ touch_paths: ['a/x.ts'], ...others[3] }), '4': item({ touch_paths: ['b/y.ts'], ...four }), '5': item({ touch_paths: ['c/z.ts'], ...others[5] }) };
      return planWave({ campaigns: [{ repo: 'r', issues, initiatives: initiatives(), ...campaign }], parallelMax: 4, sizing }).units.map((u) => [u.issue, u.members]).sort((a, b) => (a[0] as number) - (b[0] as number));
    };
    const together = [[3, [3, 4, 5]]];
    const apart = [[3, [3, 5]], [4, undefined]];

    test('is planned alone beside the rest of its milestone', () => {
      expect(units({}, zones)).toEqual(together);
      expect(units({ route: { security_review_required: true } } as QueueIssue)).toEqual(apart);
      expect(units({ touch_paths: ['db/u.ts'] }, zones)).toEqual(apart);
      expect(units({ touch_paths: ['src/**'] }, zones, { defaultTouchPaths: ['src/**'] })).toEqual(apart);
    });

    test('stays with the issues it was already planned with, and with nobody else', () => {
      const secure = { route: { security_review_required: true } } as QueueIssue;
      const recorded = (lead: number): QueueIssue => ({ group_id: `grp-${lead}`, group_lead: lead }) as QueueIssue;
      expect(units({ ...secure, ...recorded(3) }, undefined, {}, { 3: recorded(3), 5: recorded(3) })).toEqual(together);
      expect(units({ ...secure, ...recorded(3) }, undefined, {}, { 3: recorded(3) })).toEqual([[3, [3, 4]], [5, undefined]]);
      expect(units({ ...secure, ...recorded(4) })).toEqual(apart);
      expect(units(recorded(4))).toEqual(together);
    });

    test('is judged by the zones of its own campaign', () => {
      expect(units({ touch_paths: ['db/u.ts'] }, zones, { soloPaths: [] })).toEqual(together);
      expect(units({ touch_paths: ['db/u.ts'] }, PR_SIZING_DEFAULTS, { soloPaths: ['db/**'] })).toEqual(apart);
    });
  });

  test('the unit merges its members touch paths and migration slot into the lead', () => {
    const issues = { '3': item({ touch_paths: ['a/**'] }), '4': item({ touch_paths: ['b/**'], migration_slot: true }), '6': item({ touch_paths: ['b/y'], pareto: p(1, 9) }) };
    const out = plan(issues, initiatives({}, [3, 4]));
    expect(out.units.map((u) => u.id)).toEqual(['r#3']);
    expect(out.held.find((h) => h.id === 'r#6')?.reason).toBe('overlap');
  });

  test.each([
    ['initiative not active', initiatives({ status: 'proposed' })],
    ['milestone merged', { ini: { topic: 't', status: 'active', milestones: [{ id: 'M1', issues: [3, 4, 5], status: 'merged' }] } }],
    ['dependency not merged', { ini: { topic: 't', status: 'active', milestones: [{ id: 'M1', issues: [3, 4, 5], status: 'pending', depends_on: ['M2'] }, { id: 'M2', issues: [], status: 'in-flight' }] } }],
  ] as Array<[string, Record<string, Initiative>]>)('%s: no milestone unit forms', (_, ini) => {
    expect(plan(three(), ini).units.every((u) => u.members === undefined)).toBe(true);
  });

  describe('a milestone that waits on another', () => {
    const waiting = (parent: object = {}): Record<string, Initiative> => ({
      ini: { topic: 't', status: 'active', milestones: [{ id: 'A', issues: [2], status: 'pending', ...parent }, { id: 'B', issues: [3, 4], status: 'pending', depends_on: ['A'] }] } as Initiative,
    });

    test('offers none of its issues alone, and says what they wait on', () => {
      const out = plan({ '2': item(), '3': item(), '4': item(), '9': item() }, waiting());
      expect(out.units.map((u) => u.id).sort()).toEqual(['r#2', 'r#9']);
      expect(out.held).toEqual([3, 4].map((issue) => ({ id: `r#${issue}`, issue, reason: 'milestone-dependency', detail: ['ini/A'] })));
    });

    test.each([
      ['closed', { status: 'closed' }, {}],
      ['merged', { status: 'merged' }, {}],
      ['whose issues are all done though its status is not written yet', {}, { '2': { status: 'closed' } }],
      ['whose issues all moved away', { dropped: [{ issue: 2, reason: 'moved', at: 'T' }] }, {}],
    ])('opens after a parent %s', (_, parent, done) => {
      const out = plan({ '2': item({ initiative: 'other' }), '3': item(), '4': item(), ...(done as Record<string, QueueIssue>) }, waiting(parent));
      expect(out.units.find((u) => u.id === 'r#3')?.members).toEqual([3, 4]);
    });

    test.each([
      ['its initiative is not active', { status: 'proposed' }, {}],
      ['its milestone is closed by hand', {}, { status: 'closed' }],
      ['it left the milestone for good', {}, { dropped: [{ issue: 3, reason: 'moved', at: 'T' }] }],
      ['the open parent lists it too', {}, {}, { issues: [2, 3] }],
    ])('does not hold an issue when %s', (_, initiative, milestone, parent = {}) => {
      const ini = waiting(parent);
      Object.assign(ini.ini, initiative);
      Object.assign(ini.ini.milestones[1], { issues: [3] }, milestone);
      expect(plan({ '2': item(), '3': item() }, ini).held.filter((h) => h.reason === 'milestone-dependency')).toEqual([]);
    });

    test('a dependency added to a started milestone holds only what nobody started, and removing it opens the milestone again', () => {
      const stamp = { receipt_id: 'r', role: 'implementer', step: 'implement', at: 't' };
      const issues = { '2': item(), '3': { status: 'in-flight', phase: 'implement', dispatch: stamp }, '4': item({ phase: 'plan' }), '5': item() } as Record<string, QueueIssue>;
      const ini = waiting();
      Object.assign(ini.ini.milestones[1], { issues: [3, 4, 5], status: 'in-flight' });
      const reasons = (out: ReturnType<typeof plan>) => out.held.map((h) => [h.issue, h.reason]);
      const added = plan(issues, ini);
      expect(added.units.map((u) => u.issue).sort()).toEqual([2, 4]);
      expect(reasons(added)).toEqual([[3, 'running'], [5, 'milestone-dependency']]);

      delete ini.ini.milestones[1].depends_on;
      const removed = plan(issues, ini, undefined, 9);
      expect(reasons(removed)).not.toContainEqual([5, 'milestone-dependency']);
      expect(removed.units.map((u) => u.issue)).toContain(4);
    });

    test('does not hold what an issue of the open parent depends on, however far down', () => {
      const out = plan({ '2': item({ depends_on: [9] }), '9': item({ depends_on: [3] }), '3': item({ depends_on: [4] }), '4': item() }, waiting());
      expect(out.held.sort((a, b) => a.issue - b.issue)).toEqual([[2, 9], [3, 4], [9, 3]].map(([issue, dep]) => ({ id: `r#${issue}`, issue, reason: 'unmet-dependency', detail: [`r#${dep}`] })));
      expect(out.units.map((u) => u.issue)).toEqual([4]);
    });

    test.each([
      ['the fix a red trunk waits for', {}, { '8': { status: 'in-flight', phase: 'merge', pr: 80, notes: 'waiting-on-trunk-fix #9' } }],
      ['a P0 issue', { labels: ['priority:P0'] }, {}],
    ])('does not hold what %s depends on', (_, over, extra) => {
      const issues = { '2': item(), '3': item(), '4': item(), '9': item({ depends_on: [3], ...over }), ...extra } as Record<string, QueueIssue>;
      const out = plan(issues, waiting(), undefined, 9);
      expect(out.held.filter((h) => h.issue !== 8).map((h) => [h.issue, h.reason]).sort()).toEqual([[4, 'milestone-dependency'], [9, 'unmet-dependency']]);
      expect(out.units.map((u) => u.issue).sort()).toEqual([2, 3]);
    });

    test('a parent whose issue now works for another milestone is over', () => {
      const issues = { '2': item({ initiative: 'ini', milestone_id: 'B' }), '3': item() };
      const ini = waiting();
      ini.ini.milestones[1].issues = [2, 3];
      expect(plan(issues, ini).units.find((u) => u.id === 'r#2')?.members).toEqual([2, 3]);
    });

    test('lets through a P0 issue, the fix a red trunk waits for, an issue already started and one that moved to another initiative', () => {
      const issues = {
        '2': item(), '3': item({ labels: ['priority:P0'] }), '4': item(), '5': item({ phase: 'plan' }), '6': item({ initiative: 'other', milestone_id: 'X' }), '7': item(),
        '8': { status: 'in-flight', phase: 'merge', pr: 80, notes: 'waiting-on-trunk-fix #4' },
      } as Record<string, QueueIssue>;
      const ini = waiting();
      ini.ini.milestones[1].issues = [3, 4, 5, 6, 7];
      const out = plan(issues, ini, undefined, 9);
      expect(out.held.filter((h) => h.reason === 'milestone-dependency').map((h) => h.issue)).toEqual([7]);
      expect(out.units.map((u) => u.issue).sort()).toEqual([2, 3, 4, 5, 6]);
    });
  });

  test('a closed issue, a foreign-held issue and a moved issue each leave the milestone with their reason; the rest still plan as one unit', () => {
    const issues = {
      '3': item(),
      '4': item(),
      '5': { status: 'merged' },
      '6': item({ notes: 'another lane: codex' }),
      '7': item({ initiative: 'other', milestone_id: 'X1' }),
    } as Record<string, QueueIssue>;
    const out = plan(issues, initiatives({}, [3, 4, 5, 6, 7]));
    expect(out.units.find((u) => u.id === 'r#3')?.members).toEqual([3, 4]);
    expect(out.milestoneDrops).toEqual([
      { repo: 'r', initiative: 'ini', milestone: 'M1', issue: 5, reason: 'closed' },
      { repo: 'r', initiative: 'ini', milestone: 'M1', issue: 6, reason: 'claimed-elsewhere' },
      { repo: 'r', initiative: 'ini', milestone: 'M1', issue: 7, reason: 'moved' },
    ]);
  });

  test('an issue claimed by this milestone is not moved; a listed issue absent from the queue is neither member nor drop', () => {
    const issues = { '3': item({ initiative: 'ini', milestone_id: 'M1' }), '4': item() } as Record<string, QueueIssue>;
    const out = plan(issues, initiatives({}, [3, 4, 99]));
    expect(out.units.find((u) => u.id === 'r#3')?.members).toEqual([3, 4]);
    expect(out.milestoneDrops).toBeUndefined();
  });

  test('a member with another route chain is held milestone-mismatch and is not a drop', () => {
    const issues = { '3': item(), '4': item({ route: { needs_design: true } }), '5': item() };
    const out = plan(issues, initiatives());
    expect(out.units.find((u) => u.id === 'r#3')?.members).toEqual([3, 5]);
    expect(out.held.find((h) => h.id === 'r#4')).toEqual({ id: 'r#4', issue: 4, reason: 'milestone-mismatch', detail: ['r#3'] });
    expect(out.milestoneDrops).toBeUndefined();
  });

  test('a demoted member is planned alone, and the rest stay one unit', () => {
    const out = plan({ ...three(), '4': item({ group_demoted: true }) }, initiatives());
    expect(out.units.map((u) => [u.id, u.members])).toEqual([['r#3', [3, 5]], ['r#4', undefined]]);
  });

  test('recorded drops are not reported again, and a milestone with every issue gone takes no slot', () => {
    const ini = initiatives();
    ini.ini.milestones[0].dropped = [3, 4, 5].map((issue) => ({ issue, reason: 'closed', at: 't' }));
    const issues = { '3': { status: 'merged' }, '4': { status: 'closed' }, '5': { status: 'merged' } } as Record<string, QueueIssue>;
    const out = plan(issues, ini);
    expect(out.milestoneDrops).toBeUndefined();
    expect(out.units).toEqual([]);
  });

  test('a milestone with only held issues left is not offered, and is offered again without the label', () => {
    const offered = (labels: string[]) => {
      const issues: Record<string, QueueIssue> = { '10': item({ status: 'merged' }), '11': item({ labels }) };
      return planWave({ campaigns: [{ repo: 'r', issues, ownerGateLabel: ['gate:pending', 'wait'], initiatives: initiatives({}, [10, 11]) }], parallelMax: 4 });
    };
    const held = offered(['wait']);
    expect(held.units).toEqual([]);
    expect(held.held).toEqual([{ id: 'r#11', issue: 11, reason: 'owner' }]);
    expect(offered([]).units.map((u) => u.id)).toEqual(['r#11']);
  });

  test('forwards campaign ownerGateLabel to milestone candidate probe', () => {
    const issues: Record<string, QueueIssue> = {
      '10': item({ labels: ['needs-owner'] }),
      '11': item(),
    };
    const out = planWave({
      campaigns: [{ repo: 'r', issues, ownerGateLabel: null, initiatives: initiatives({}, [10, 11]) }],
      parallelMax: 4,
    });
    expect(out.units.map((u) => [u.id, u.members])).toEqual([['r#10', [10, 11]]]);
    expect(out.held).toEqual([{ id: 'r#11', issue: 11, reason: 'grouped', detail: ['r#10'] }]);
  });
});

describe('releaseOwnSessionHolds', () => {
  const noted = (notes: string): Record<string, QueueIssue> => ({ '1': { status: 'blocked', pr: 11, notes } });

  test('an own-session note on an entry with a pr no longer holds it foreign', () => {
    const issues = noted('another session: sess_me');
    expect(drainStep(issues['1'])).toEqual({ kind: 'held', reason: 'foreign', weight: null });
    const released = releaseOwnSessionHolds(issues, ['sess_old', 'sess_me']);
    expect(released['1'].notes).toBeUndefined();
    expect(drainStep(released['1'])).not.toMatchObject({ kind: 'held', reason: 'foreign' });
    expect(issues['1'].notes).toBe('another session: sess_me');
  });

  test('a note naming another session still holds', () => {
    const released = releaseOwnSessionHolds(noted('another session: sess_peer'), ['sess_me']);
    expect(drainStep(released['1'])).toEqual({ kind: 'held', reason: 'foreign', weight: null });
  });

  test.each([[undefined], [[]]])('an absent or empty own list returns issues deep-equal to the input (%p)', (own) => {
    const issues = noted('another session: sess_me');
    expect(releaseOwnSessionHolds(issues, own ?? [])).toEqual(issues);
  });
});

describe('planWave not-before hold', () => {
  const at = '2027-01-01T09:00Z';
  const wave = (issue: QueueIssue, now: string) => planWave({ campaigns: [{ repo: 'r', issues: { '5': issue, '6': ready({ pareto: p(8, 2) }) } }], parallelMax: 4, nowMs: Date.parse(now) });

  test.each([['new', {}], ['continuing', { phase: 'plan', route: { task_type: 'feature' } }]] as Array<[string, QueueIssue]>)(
    'a %s issue is held with its time until then, and planned from that minute on with the same entry',
    (_name, over) => {
      const entry = ready({ pareto: p(9, 2), not_before: at, ...over });
      const before = wave(entry, '2027-01-01T08:59:00Z');
      expect(before.held).toContainEqual({ id: 'r#5', issue: 5, reason: 'not-before', detail: [at] });
      expect(before.units.map((u) => u.issue)).toEqual([6]);
      expect(wave(entry, '2027-01-01T09:00:00Z').units.map((u) => u.issue).sort()).toEqual([5, 6]);
    },
  );

  test('without a given time the wave reads the clock', () => {
    const planned = (not_before: string) => planWave({ campaigns: [{ repo: 'r', issues: { '5': ready({ pareto: p(9, 2), not_before }) } }], parallelMax: 4 }).units.length;
    expect(planned('2020-01-01T00:00Z')).toBe(1);
    expect(planned('2999-01-01T00:00Z')).toBe(0);
  });

  test('a wave with only times left to wait for says so, with the earliest one', () => {
    const now = Date.parse('2027-01-01T08:00:00Z');
    const left = (issues: Record<string, QueueIssue>) => {
      const { rest, wakeAt } = planWave({ campaigns: [{ repo: 'r', issues }], parallelMax: 4, nowMs: now });
      return { rest, wakeAt };
    };
    const owner = { status: 'blocked', notes: 'awaiting-user' } as QueueIssue;
    const waits = { '5': ready({ not_before: '2027-01-02T07:00Z' }), '6': ready({ not_before: at }) };
    expect(left(waits)).toEqual({ rest: 'wait-time', wakeAt: at });
    expect(left({ ...waits, '7': owner })).toEqual({ rest: 'wait-time', wakeAt: at });
    expect(left({ ...waits, '7': ready({ notes: 'another lane: codex' }) })).toEqual({ rest: 'wait-foreign', wakeAt: undefined });
    expect(left({ '7': owner })).toEqual({ rest: 'parked', wakeAt: undefined });
  });

  test('an open pull request is still worked on and merged', () => {
    const open = { status: 'in-flight', pr: 9, route: {}, pr_facts: { state: 'open', verdict: 'LGTM', mergeable: true }, not_before: at } as QueueIssue;
    expect(wave(open, '2027-01-01T08:00:00Z').actions.map((a) => a.issue)).toEqual([5]);
  });
});

describe('planWave peer-claim hold', () => {
  const issues = (): Record<string, QueueIssue> => ({ '5': ready({ pareto: p(9, 2) }), '6': ready({ pareto: p(8, 2) }) });
  const plan = (peerClaims?: Record<string, string>, skip?: string[]) =>
    planWave({ campaigns: [{ repo: 'r', issues: issues(), ...(peerClaims ? { peerClaims } : {}) }], parallelMax: 4, ...(skip ? { skip } : {}) });

  test('a unit a peer claims is held peer-claim with the session as detail and is not a unit; an unclaimed one still is', () => {
    const r = plan({ '5': 'sess_peer' });
    expect(r.held).toContainEqual({ id: 'r#5', issue: 5, reason: 'peer-claim', detail: ['sess_peer'] });
    expect(r.units.map((u) => u.issue)).toEqual([6]);
  });

  test('a unit also in the declared skips is taken out by the skip first, so it gets no peer-claim row', () => {
    const r = plan({ '5': 'sess_peer' }, ['r#5']);
    expect(r.held.filter((h) => h.id === 'r#5')).toEqual([]);
  });

  test('a peer-claimed merge-gate action is dropped from actions', () => {
    const open = { '7': { status: 'in-flight', pr: 9, route: {}, pr_facts: { state: 'open', verdict: 'LGTM', mergeable: true } } as QueueIssue };
    const base = { campaigns: [{ repo: 'r', issues: open }], parallelMax: 4 };
    expect(planWave(base).actions.map((a) => a.issue)).toEqual([7]);
    const held = planWave({ campaigns: [{ ...base.campaigns[0], peerClaims: { '7': 'sess_peer' } }], parallelMax: 4 });
    expect(held.actions).toEqual([]);
    expect(held.held).toContainEqual({ id: 'r#7', issue: 7, reason: 'peer-claim', detail: ['sess_peer'] });
  });

  test('peerClaims omitted or empty reproduces today plan', () => {
    expect(plan({})).toEqual(plan());
  });

  test('two campaign entries keep their own peerClaims for the same issue number', () => {
    const r = planWave({ campaigns: [{ repo: 'a', issues: issues(), peerClaims: { '5': 'sess_peer' } }, { repo: 'b', issues: issues() }], parallelMax: 4 });
    expect(r.held.map((h) => h.id)).toEqual(['a#5']);
    expect(r.units.map((u) => u.id)).toContain('b#5');
  });

  test('checkProposal reports R1 for a proposed peer-claim-held unit and ok without the claim', () => {
    const proposal = { units: [{ id: 'r#5', step: 'plan', chain: ['plan', 'implement', 'review'] }, { id: 'r#6', step: 'plan', chain: ['plan', 'implement', 'review'] }] };
    const input = (peerClaims?: Record<string, string>) => ({ campaigns: [{ repo: 'r', issues: issues(), ...(peerClaims ? { peerClaims } : {}) }], parallelMax: 4 });
    expect(checkProposal(input(), proposal).ok).toBe(true);
    const r = checkProposal(input({ '5': 'sess_peer' }), proposal);
    expect(r.violations.filter((v) => v.rule === 'R1').map((v) => v.message)).toEqual(['r#5 cannot run now: held (peer-claim)']);
  });
});

describe('planWave sizes the wave from the total', () => {
  const p1 = { gain: 8, effort: 5, priority: 48 };
  const stamp = { at: '2026-01-01T00:00:00.000Z', step: 'implement' } as QueueIssue['dispatch'];
  const issues = (): Record<string, QueueIssue> => ({
    '1': { status: 'in-flight', phase: 'implement', dispatch: stamp, pareto: p1 },
    '2': { status: 'in-flight', phase: 'implement', dispatch: stamp, pareto: p1 },
    '3': { status: 'ready', phase: 'plan', pareto: p1, route: { task_type: 'feature' } } as QueueIssue,
    '4': { status: 'ready', pareto: p1 },
    '5': { status: 'ready', pareto: p1 },
  });
  const usage = (over: object) => ({ verdict: 'GO', workers: 4, reasons: [], wake_at: null, hours_to_reset: null, weekly_fit: null, ...over }) as UsageVerdict;
  const wave = (over: Partial<WaveInput>) => planWave({ campaigns: [{ repo: 'r', issues: issues() }], parallelMax: 4, ...over });

  test('live workers count against what the tokens can carry', () => {
    expect(wave({ usage: usage({ workers: 3 }) })).toMatchObject({ slots: 1, scale: { target: 3, live: 2, slots: 1, limited_by: 'tokens' } });
    expect(wave({ usage: usage({ workers: 2 }) }).units).toEqual([]);
  });

  test('NO-NEW-STARTS holds new issues and lets started ones go on', () => {
    const plan = wave({ usage: usage({ verdict: 'NO-NEW-STARTS', workers: 0 }) });
    expect(plan.units.map((u) => u.issue)).toEqual([3]);
    expect(plan.held.filter((h) => h.reason === 'no-new-starts').map((h) => h.issue)).toEqual([4, 5]);
  });

  test('a pause is named in the decision', () => {
    expect(wave({ usage: usage({ verdict: 'STOP-CAMPAIGN', workers: 0, reasons: ['weekly 80% >= 80%'] }) }).scale).toMatchObject({ slots: 0, limited_by: 'stop', reason: '4 to 2: limited by stop (usage STOP-CAMPAIGN: weekly 80% >= 80%)' });
  });

  test('stale unavailable reading (workers 1, fit 1) caps the wave to 1 even with a scaling block or CI reading (ADR-148)', () => {
    const staleWithScaling = wave({
      scaling: { floor: 2, cap: 12, mb_per_worker: 1000 },
      usage: usage({ verdict: 'unavailable', workers: 1, fit: 1, ci: null, free_slots: null, reasons: ['rate-limit cache stale (900s > 600s)'] }),
    });
    expect(staleWithScaling.scale).toMatchObject({ capacity: 1, slots: 0, limited_by: 'tokens' });

    const staleWithCi = wave({
      scaling: { floor: 2, cap: 12, mb_per_worker: 1000 },
      usage: usage({
        verdict: 'unavailable',
        workers: 1,
        fit: 1,
        ci: { idle_runners: 4, queued_jobs: 0 },
        free_slots: null,
        reasons: ['rate-limit cache stale (900s > 600s)'],
      }),
    });
    expect(staleWithCi.scale).toMatchObject({ capacity: 1, slots: 0, limited_by: 'tokens' });

    // Non-stale unavailable where CI lowered workers (fit stays parallel_max 4): soft CI term yields to scaling.floor 2.
    const nonStaleCi = wave({
      scaling: { floor: 2, cap: 12, mb_per_worker: 1000 },
      usage: usage({
        verdict: 'unavailable',
        workers: 1,
        fit: 4,
        ci: { idle_runners: 0, busy_runners: 2, queued_jobs: 3 },
        free_slots: null,
        reasons: ['no rate-limit cache'],
      }),
    });
    expect(nonStaleCi.scale).toMatchObject({ capacity: 2, limited_by: 'floor' });
  });
});

test('#2956 a dependency outside the queue is met once the sync recorded it in landed_deps', () => {
  const entry = { status: 'ready', depends_on: [5] };
  expect(waveOf({ '10': entry }).waves[10]).toBe(1);
  expect(waveOf({ '10': { ...entry, landed_deps: [5] } }).waves[10]).toBe(0);
});

describe('the audit draft pull request', () => {
  test.each(['blocked', 'ready'])('is never reviewed, fixed or merged while the entry is %s', (status) => {
    expect(drainStep({ status, kind: 'audit', pr: 41, notes: 'awaiting-audit-pr #41', pr_facts: { state: 'open', verdict: null } } as never)).toEqual({ kind: 'held', reason: 'owner', weight: null });
  });
});

describe('cross-repo queue keys (#3616)', () => {
  test('heldOf ignores cross-repo keys instead of emitting NaN entries', () => {
    const issues: Record<string, QueueIssue> = {
      '42': ready({ notes: 'awaiting-user-clarification' }),
      'other#7': ready({ notes: 'awaiting-user-clarification' }),
      'other#8': openPr({ notes: 'delivered-at-LGTM (leave-open)', ...facts('LGTM') }),
    };
    expect(heldOf(issues)).toEqual([{ issue: 42, reason: 'owner' }]);
  });

  test('waveOf ignores cross-repo keys instead of inserting NaN waves', () => {
    const issues: Record<string, QueueIssue> = {
      '42': ready(),
      'other#7': ready(),
    };
    expect(waveOf(issues)).toEqual({ waves: { 42: 0 }, cycles: [] });
  });

  test('orderIssues and orderReady ignore cross-repo keys without throwing', () => {
    const issues: Record<string, QueueIssue> = {
      '42': ready({ pareto: p(7, 2) }),
      'other#7': ready({ pareto: p(9, 1) }),
    };
    expect(orderIssues(issues, () => true)).toEqual([42]);
    expect(orderReady(issues)).toEqual([42]);
  });

  test('planWave ignores cross-repo keys without throwing', () => {
    const issues: Record<string, QueueIssue> = {
      '42': ready({ pareto: p(7, 2) }),
      'other#7': { status: 'merged' },
      'other#8': ready({ notes: 'awaiting-user-clarification' }),
      'other#9': ready({ pareto: p(9, 1) }),
    };
    const plan = planWave({ campaigns: [{ repo: 'r', issues }], parallelMax: 4 });
    expect(plan.units.map((u) => u.issue)).toEqual([42]);
    expect(plan.held).toEqual([]);
  });
});
