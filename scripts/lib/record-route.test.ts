import { describe, expect, test } from 'bun:test';
import { latestRoute } from './route-artifacts.ts';
import { drainStep } from './pareto-order.ts';
import { planRecordRoute, planRouterAttempt, ROUTER_ATTEMPT_LIMIT } from './record-route.ts';

const route = (over: Record<string, unknown> = {}) => ({
  needs_split: false,
  needs_clarification: false,
  needs_research: false,
  needs_investigation: false,
  needs_design: false,
  needs_brainstorm: false,
  needs_analysis: false,
  task_type: 'feature',
  plan_mode: 'quick',
  security_review_required: false,
  docs_impact: false,
  ui: false,
  confidence: { split: 90, design: 90, plan_mode: 90, security: 90, docs: 90, brainstorm: 90, analysis: 90, ui: 90 },
  body_hash: 'a'.repeat(64),
  computed_at_phase: 'handle',
  revision: 1,
  ...over,
});
const input = (over: Record<string, unknown> = {}) => ({ status: 'routed', trigger: 'initial', route: route(), local_analyze: null, ...over });
const queue = () => ({ refreshed_at: 'x', issues: { '7': { status: 'ready', phase: 'handle' } } });
const ledger = () => ({ refreshed_at: 'x', next_id: 1, findings: [], next_routing_id: 1, routing_decisions: [] });
const now = '2026-12-03T10:00:00.000Z';

test('neither a route nor a router spawn is recorded for an issue that waits for the owner to accept it', () => {
  const held = { issues: { '7': { status: 'blocked', awaiting_acceptance: true } } };
  const refused = { ok: false as const, reason: 'issue #7 waits for the owner to accept it' };
  expect(planRecordRoute({ input: input(), ledger: ledger(), queue: held, issue: 7, now })).toEqual(refused);
  expect(planRouterAttempt({ queue: held, issue: 7, now })).toEqual(refused);
});

describe('planRecordRoute', () => {
  test('writes the ledger row and the queue route together, and the gate reads the new route', () => {
    const plan = planRecordRoute({ input: input(), ledger: ledger(), queue: queue(), issue: 7, now });
    if (!plan.ok || !plan.recorded) throw new Error('expected a recorded plan');
    expect(plan.id).toBe('R-00001');
    expect(plan.ledger.next_routing_id).toBe(2);
    expect(plan.ledger.refreshed_at).toBe(now);
    expect(plan.ledger.routing_decisions[0]).toEqual({
      id: 'R-00001',
      issue_ref: 7,
      trigger: 'initial',
      route: route(),
      local_analyze: null,
      created_at: now,
    });
    expect(plan.queue.issues['7'].route).toEqual(route());
    expect(plan.queue.refreshed_at).toBe(now);
    expect(latestRoute(plan.ledger, plan.queue, 7)).toEqual(route());
  });

  test('copies rationale and local_analyze verbatim when present', () => {
    const local = { triggered: true, reason: 'r' };
    const plan = planRecordRoute({ input: input({ rationale: 'why', local_analyze: local }), ledger: ledger(), queue: queue(), issue: 7, now });
    if (!plan.ok || !plan.recorded) throw new Error('expected a recorded plan');
    expect(plan.ledger.routing_decisions[0].rationale).toBe('why');
    expect(plan.ledger.routing_decisions[0].local_analyze).toEqual(local);
  });

  test('a later route supersedes a lower-id row for the same issue and pads the id', () => {
    const l = { ...ledger(), next_routing_id: 41, routing_decisions: [{ id: 'R-00040', issue_ref: 7, route: route({ needs_design: true }) }] };
    const plan = planRecordRoute({ input: input({ route: route({ revision: 2 }) }), ledger: l, queue: queue(), issue: 7, now });
    if (!plan.ok || !plan.recorded) throw new Error('expected a recorded plan');
    expect(plan.id).toBe('R-00041');
    expect(latestRoute(plan.ledger, plan.queue, 7)).toEqual(route({ revision: 2 }));
  });

  test('the same route again records nothing', () => {
    const first = planRecordRoute({ input: input(), ledger: ledger(), queue: queue(), issue: 7, now });
    if (!first.ok || !first.recorded) throw new Error('expected a recorded plan');
    const again = planRecordRoute({ input: input(), ledger: first.ledger, queue: first.queue, issue: 7, now: '2026-12-03T11:00:00.000Z' });
    expect(again).toEqual({ ok: true, recorded: false });
  });

  test.each([
    ['a missing route flag', input({ route: { ...route(), needs_split: undefined } }), 'needs_split'],
    ['status not routed', input({ status: 'error', error: 'x' }), 'status'],
    ['a trigger outside the enum', input({ trigger: 'whenever' }), 'trigger'],
  ])('%s is refused naming the field', (_n, bad, field) => {
    const plan = planRecordRoute({ input: bad, ledger: ledger(), queue: queue(), issue: 7, now });
    expect(plan.ok).toBe(false);
    if (!plan.ok) expect(plan.reason).toContain(field);
  });

  test('an unknown issue is refused', () => {
    const plan = planRecordRoute({ input: input(), ledger: ledger(), queue: queue(), issue: 99, now });
    expect(plan).toEqual({ ok: false, reason: 'issue #99 is not in queue.json' });
  });
});

describe('planRouterAttempt', () => {
  const prQueue = (entry: Record<string, unknown> = {}) => ({ refreshed_at: 'x', issues: { '7': { status: 'in_review', phase: 'review', pr: 12, ...entry } } });

  test('the limit is two spawns', () => {
    expect(ROUTER_ATTEMPT_LIMIT).toBe(2);
  });

  test('the first spawn counts and leaves the notes alone', () => {
    const plan = planRouterAttempt({ queue: prQueue(), issue: 7, now });
    if (!plan.ok || !plan.recorded) throw new Error('expected a recorded plan');
    expect(plan.queue.issues['7'].router_attempts).toBe(1);
    expect(plan.queue.issues['7'].notes).toBeUndefined();
    expect(plan.queue.refreshed_at).toBe(now);
  });

  test('the second spawn parks the entry for the owner', () => {
    const plan = planRouterAttempt({ queue: prQueue({ router_attempts: 1 }), issue: 7, now });
    if (!plan.ok || !plan.recorded) throw new Error('expected a recorded plan');
    expect(plan.queue.issues['7'].router_attempts).toBe(2);
    expect(plan.queue.issues['7'].notes).toBe('awaiting-user: router never recorded a route');
  });

  test('an entry that already has a route is refused', () => {
    const plan = planRouterAttempt({ queue: prQueue({ route: route() }), issue: 7, now });
    expect(plan).toEqual({ ok: false, reason: 'issue #7 already has a recorded route; no router spawn to count' });
  });

  test('an unknown issue is refused', () => {
    expect(planRouterAttempt({ queue: prQueue(), issue: 99, now })).toEqual({ ok: false, reason: 'issue #99 is not in queue.json' });
  });

  test('a route recorded after the park note releases the entry from the owner hold', () => {
    const first = planRouterAttempt({ queue: prQueue(), issue: 7, now });
    if (!first.ok) throw new Error('expected a plan');
    const second = planRouterAttempt({ queue: first.queue, issue: 7, now });
    if (!second.ok) throw new Error('expected a plan');
    expect(drainStep(second.queue.issues['7'])).toEqual({ kind: 'held', reason: 'owner', weight: null });
    const plan = planRecordRoute({ input: input(), ledger: ledger(), queue: second.queue, issue: 7, now });
    if (!plan.ok || !plan.recorded) throw new Error('expected a recorded plan');
    expect(plan.queue.issues['7'].notes).toBeUndefined();
    expect(drainStep(plan.queue.issues['7'])).not.toEqual({ kind: 'held', reason: 'owner', weight: null });
  });

  test('recording a route keeps a note that is not the park note', () => {
    const plan = planRecordRoute({ input: input(), ledger: ledger(), queue: prQueue({ notes: 'CI red: lint' }), issue: 7, now });
    if (!plan.ok || !plan.recorded) throw new Error('expected a recorded plan');
    expect(plan.queue.issues['7'].notes).toBe('CI red: lint');
  });

  test('recording a route clears the counter', () => {
    const plan = planRecordRoute({ input: input(), ledger: ledger(), queue: prQueue({ router_attempts: 1 }), issue: 7, now });
    if (!plan.ok || !plan.recorded) throw new Error('expected a recorded plan');
    expect(plan.queue.issues['7'].router_attempts).toBeUndefined();
    expect(plan.queue.issues['7'].route).toEqual(route());
  });
});
