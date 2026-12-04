import { describe, expect, test } from 'bun:test';
import { PR_SIZING_DEFAULTS, type PrSizing } from '../pr-sizing.ts';
import { planBatch, resolveBatchVerify, settleBatch, type BatchCandidate } from './batch-verify.ts';

const on: PrSizing = { ...PR_SIZING_DEFAULTS, batch_verify: true, batch_gate_allows: true };
const hex = (n: number | string): string => String(n).padStart(40, '0').replace(/[^0-9a-f]/g, 'a').slice(-40);
const cand = (pr: number, extra: Partial<BatchCandidate> = {}): BatchCandidate => ({ pr, issue: pr + 1000, head_sha: hex(pr), base: 'main', stacked_on: null, eligible: true, ...extra });
const three = [cand(1), cand(2), cand(3)];
const base = hex('b');
const heads = (members: BatchCandidate[]) => Object.fromEntries(members.map((m) => [m.pr, m.head_sha]));

describe('(a) a green batch on matching heads merges every member', () => {
  test('planBatch batches three eligible PRs', () => {
    const plan = planBatch({ sizing: on, target_branch: 'main', candidates: three });
    expect(plan.mode).toBe('batch');
    expect(plan.members).toEqual([1, 2, 3]);
    expect(plan.excluded).toEqual([]);
  });

  test('settleBatch merges all three', () => {
    const out = settleBatch({ members: three, target_branch: 'main', batch_base: base, base_now: base, batch: 'green', batch_heads: heads(three) });
    expect(out.merge).toEqual([1, 2, 3]);
    expect(out.failing).toEqual([]);
    expect(out.verify_singly).toEqual([]);
    expect(out.pending).toEqual([]);
  });
});

describe('(b) a red batch falls back to per-PR verification', () => {
  test('every member verifies singly and nothing merges', () => {
    const out = settleBatch({ members: three, target_branch: 'main', batch_base: base, base_now: base, batch: 'red', batch_heads: heads(three) });
    expect(out.verify_singly).toEqual([1, 2, 3]);
    expect(out.merge).toEqual([]);
    expect(out.failing).toEqual([]);
  });
});

describe('(c) singles after a red batch name the failing PR and merge the rest', () => {
  test('merge keeps input order, failing names #2', () => {
    const out = settleBatch({ members: three, target_branch: 'main', batch_base: base, base_now: base, batch: 'red', batch_heads: heads(three), singles: { 1: 'green', 2: 'red', 3: 'green' }, single_heads: heads(three) });
    expect(out.merge).toEqual([1, 3]);
    expect(out.failing).toEqual([2]);
    expect(out.verify_singly).toEqual([]);
    expect(out.reason).toContain('#2');
  });
});

describe('(d) stale-verdict guard: a moved head voids a green batch', () => {
  test('one head moved: no PR merges on the batch, all verify singly', () => {
    const out = settleBatch({ members: three, target_branch: 'main', batch_base: base, base_now: base, batch: 'green', batch_heads: { ...heads(three), 2: hex('older') } });
    expect(out.merge).toEqual([]);
    expect(out.verify_singly).toEqual([1, 2, 3]);
    expect(out.reason).toContain('#2');
  });

  test('a member with no recorded batch head voids the batch', () => {
    const out = settleBatch({ members: three, target_branch: 'main', batch_base: base, base_now: base, batch: 'green', batch_heads: { 1: hex(1), 2: hex(2) } });
    expect(out.merge).toEqual([]);
    expect(out.verify_singly).toEqual([1, 2, 3]);
  });

  test('a void batch merges a member only on its own green single, run on the head passed as current', () => {
    const out = settleBatch({ members: three, target_branch: 'main', batch_base: base, base_now: base, batch: 'green', batch_heads: { ...heads(three), 2: hex('older') }, singles: { 1: 'green', 2: 'green', 3: 'red' }, single_heads: heads(three) });
    expect(out.merge).toEqual([1, 2]);
    expect(out.failing).toEqual([3]);
  });

  test('an empty head on both sides is never merged', () => {
    const empty = [cand(1, { head_sha: '' }), cand(2, { head_sha: '' })];
    const out = settleBatch({ members: empty, target_branch: 'main', batch_base: base, base_now: base, batch: 'green', batch_heads: { 1: '', 2: '' }, singles: { 1: 'green', 2: 'green' } });
    expect(out.merge).toEqual([]);
    expect(out.excluded.map((e) => e.pr)).toEqual([1, 2]);
  });

  test('a non-hex recorded batch head voids the batch', () => {
    const out = settleBatch({ members: three, target_branch: 'main', batch_base: base, base_now: base, batch: 'green', batch_heads: { ...heads(three), 3: 'zz'.repeat(20) } });
    expect(out.merge).toEqual([]);
    expect(out.verify_singly).toEqual([1, 2, 3]);
  });

  test('a green single on head A is not merged when the member is re-read at head B', () => {
    const atB = [cand(1), cand(2, { head_sha: hex('b') }), cand(3)];
    const out = settleBatch({ members: atB, target_branch: 'main', batch_base: base, base_now: base, batch: 'red', batch_heads: heads(three), singles: { 1: 'green', 2: 'green', 3: 'green' }, single_heads: { ...heads(three), 2: hex('a') } });
    expect(out.merge).toEqual([1, 3]);
    expect(out.verify_singly).toEqual([2]);
  });

  test('a green single with no recorded or a non-hex head is not merged', () => {
    const out = settleBatch({ members: three, target_branch: 'main', batch_base: base, base_now: base, batch: 'red', batch_heads: heads(three), singles: { 1: 'green', 2: 'green', 3: 'green' }, single_heads: { 1: hex(1), 2: '' } });
    expect(out.merge).toEqual([1]);
    expect(out.verify_singly).toEqual([2, 3]);
  });

  test('a head that moved after the batch ran is not merged by the batch', () => {
    const moved = [cand(1), cand(2, { head_sha: hex('moved') }), cand(3)];
    const out = settleBatch({ members: moved, target_branch: 'main', batch_base: base, base_now: base, batch: 'green', batch_heads: heads(three) });
    expect(out.merge).toEqual([]);
    expect(out.reason).toContain('#2');
  });

  test('settle re-applies the plan exclusions: stacked, foreign base and fewer than two never merge', () => {
    const mixed = [cand(1), cand(2), cand(3, { stacked_on: 9 }), cand(4, { base: 'dev' })];
    const out = settleBatch({ members: mixed, target_branch: 'main', batch_base: base, base_now: base, batch: 'green', batch_heads: heads(mixed) });
    expect(out.merge).toEqual([1, 2]);
    expect(out.excluded.map((e) => e.pr)).toEqual([3, 4]);
    const lone = settleBatch({ members: [cand(1), cand(2, { eligible: false })], target_branch: 'main', batch_base: base, base_now: base, batch: 'green', batch_heads: heads(three) });
    expect(lone.merge).toEqual([]);
    expect(lone.excluded.map((e) => e.pr)).toEqual([2, 1]);
  });

  test('a pending batch never merges anything', () => {
    const out = settleBatch({ members: three, target_branch: 'main', batch_base: base, base_now: base, batch: 'pending', batch_heads: heads(three) });
    expect(out.merge).toEqual([]);
    expect(out.pending).toEqual([1, 2, 3]);
    expect(out.verify_singly).toEqual([]);
  });
});

describe('(e) opt-in states', () => {
  test('batch_verify off, gate allows on', () => {
    const plan = planBatch({ sizing: { ...on, batch_verify: false }, target_branch: 'main', candidates: three });
    expect(plan).toMatchObject({ mode: 'per-pr', members: [] });
    expect(plan.reasons.join(' ')).toContain('batch_verify');
  });

  test('batch_verify on, gate allows off', () => {
    const plan = planBatch({ sizing: { ...on, batch_gate_allows: false }, target_branch: 'main', candidates: three });
    expect(plan).toMatchObject({ mode: 'per-pr', members: [] });
    expect(plan.reasons.join(' ')).toContain('batch_gate_allows');
  });

  test('both absent (defaults)', () => {
    const resolved = resolveBatchVerify(PR_SIZING_DEFAULTS);
    expect(resolved.enabled).toBe(false);
    expect(resolved.reasons).toHaveLength(2);
  });
});

describe('(f) exclusions', () => {
  test('a stacked member and a foreign-base member are excluded; the rest still batch', () => {
    const candidates = [cand(1), cand(2), cand(3, { stacked_on: 1 }), cand(4, { base: 'feature/x' }), cand(5, { eligible: false })];
    const plan = planBatch({ sizing: on, target_branch: 'main', candidates });
    expect(plan.mode).toBe('batch');
    expect(plan.members).toEqual([1, 2]);
    expect(plan.excluded.map((e) => e.pr)).toEqual([3, 4, 5]);
    expect(plan.excluded.every((e) => e.reason.length > 0)).toBe(true);
  });

  test('fewer than two remaining members is per-pr', () => {
    const plan = planBatch({ sizing: on, target_branch: 'main', candidates: [cand(1), cand(2, { stacked_on: 1 })] });
    expect(plan).toMatchObject({ mode: 'per-pr', members: [] });
  });
});

describe('(g) pending singles', () => {
  test('a pending single is neither merged nor failing, and does not hide the other verdicts', () => {
    const out = settleBatch({ members: three, target_branch: 'main', batch_base: base, base_now: base, batch: 'red', batch_heads: heads(three), singles: { 1: 'green', 2: 'pending', 3: 'red' }, single_heads: heads(three) });
    expect(out.merge).toEqual([1]);
    expect(out.failing).toEqual([3]);
    expect(out.pending).toEqual([2]);
  });

  test('members with no single yet stay in verify_singly while others are settled', () => {
    const out = settleBatch({ members: three, target_branch: 'main', batch_base: base, base_now: base, batch: 'red', batch_heads: heads(three), singles: { 1: 'green' }, single_heads: heads(three) });
    expect(out.merge).toEqual([1]);
    expect(out.verify_singly).toEqual([2, 3]);
  });
});

describe('T5 regression pin: the default path is per-pr', () => {
  test('opt-in absent', () => {
    expect(planBatch({ sizing: PR_SIZING_DEFAULTS, target_branch: 'main', candidates: three })).toMatchObject({ mode: 'per-pr', members: [] });
  });
  test('only one key true', () => {
    expect(planBatch({ sizing: { ...PR_SIZING_DEFAULTS, batch_verify: true }, target_branch: 'main', candidates: three }).mode).toBe('per-pr');
    expect(planBatch({ sizing: { ...PR_SIZING_DEFAULTS, batch_gate_allows: true }, target_branch: 'main', candidates: three }).mode).toBe('per-pr');
  });
  test('one eligible PR', () => {
    expect(planBatch({ sizing: on, target_branch: 'main', candidates: [cand(1)] })).toMatchObject({ mode: 'per-pr', members: [] });
  });
  test('stacked members', () => {
    const plan = planBatch({ sizing: on, target_branch: 'main', candidates: [cand(1, { stacked_on: 9 }), cand(2, { stacked_on: 9 })] });
    expect(plan).toMatchObject({ mode: 'per-pr', members: [] });
  });
  test('falsifiable: both keys true with three eligible PRs batches', () => {
    expect(planBatch({ sizing: on, target_branch: 'main', candidates: three }).mode).toBe('batch');
  });
});

describe('(h) pinned base: a green batch merges only on the base it ran on', () => {
  test('matching base merges all and the receipt carries the pinned SHA', () => {
    const out = settleBatch({ members: three, target_branch: 'main', batch_base: base, base_now: base, batch: 'green', batch_heads: heads(three) });
    expect(out.merge).toEqual([1, 2, 3]);
    expect(out.base_sha).toBe(base);
  });

  test('a moved base voids the green batch for every member', () => {
    const out = settleBatch({ members: three, target_branch: 'main', batch_base: base, base_now: hex('c'), batch: 'green', batch_heads: heads(three) });
    expect(out.merge).toEqual([]);
    expect(out.verify_singly).toEqual([1, 2, 3]);
    expect(out.reason).toContain('base moved');
  });

  test('an empty, abbreviated or uppercase base on either side voids the batch', () => {
    for (const [batch_base, base_now] of [['', ''], [base, ''], ['', base], ['abc1234', 'abc1234'], [base.toUpperCase(), base.toUpperCase()], [base, base.toUpperCase()]]) {
      const out = settleBatch({ members: three, target_branch: 'main', batch_base, base_now, batch: 'green', batch_heads: heads(three) });
      expect(out.merge).toEqual([]);
      expect(out.verify_singly).toEqual([1, 2, 3]);
      expect(out.reason).toContain('base moved');
    }
  });

  test('a malformed base is not recorded as the receipt', () => {
    const out = settleBatch({ members: three, target_branch: 'main', batch_base: 'abc1234', base_now: 'abc1234', batch: 'green', batch_heads: heads(three) });
    expect(out.base_sha).toBeNull();
  });

  test('a red or pending batch is unchanged by the base values', () => {
    const red = settleBatch({ members: three, target_branch: 'main', batch_base: base, base_now: hex('c'), batch: 'red', batch_heads: heads(three) });
    expect(red.verify_singly).toEqual([1, 2, 3]);
    expect(red.reason).toBe('batch red: verifying singly');
    const pending = settleBatch({ members: three, target_branch: 'main', batch_base: '', base_now: hex('c'), batch: 'pending', batch_heads: heads(three) });
    expect(pending.pending).toEqual([1, 2, 3]);
    expect(pending.merge).toEqual([]);
  });

  test('a moved base voids a batch while singles on current heads still merge', () => {
    const out = settleBatch({ members: three, target_branch: 'main', batch_base: base, base_now: hex('c'), batch: 'green', batch_heads: heads(three), singles: { 1: 'green', 2: 'green', 3: 'green' }, single_heads: heads(three) });
    expect(out.merge).toEqual([1, 2, 3]);
  });
});

describe('(i) drop-out: a green batch never merges an unverified subset', () => {
  test('dropping one of three voids the batch and every remaining member verifies singly', () => {
    const out = settleBatch({ members: three, target_branch: 'main', batch_base: base, base_now: base, dropped: [2], batch: 'green', batch_heads: heads(three) });
    expect(out.merge).toEqual([]);
    expect(out.excluded).toContainEqual({ pr: 2, reason: 'dropped at per-PR gate' });
    expect(out.verify_singly).toEqual([1, 3]);
    expect(out.reason).toContain('#2');
  });

  test('the remainder still merges on its own green singles', () => {
    const out = settleBatch({ members: three, target_branch: 'main', batch_base: base, base_now: base, dropped: [2], batch: 'green', batch_heads: heads(three), singles: { 1: 'green', 3: 'green' }, single_heads: heads(three) });
    expect(out.merge).toEqual([1, 3]);
  });

  test('a dropped PR that is not a member is ignored', () => {
    const out = settleBatch({ members: three, target_branch: 'main', batch_base: base, base_now: base, dropped: [9], batch: 'green', batch_heads: heads(three) });
    expect(out.merge).toEqual([1, 2, 3]);
    expect(out.excluded).toEqual([]);
  });

  test('a dropped member that is also ineligible still voids the green batch', () => {
    const mixed = [cand(1), cand(2, { eligible: false }), cand(3)];
    const out = settleBatch({ members: mixed, target_branch: 'main', batch_base: base, base_now: base, dropped: [2], batch: 'green', batch_heads: heads(mixed) });
    expect(out.merge).toEqual([]);
    expect(out.verify_singly).toEqual([1, 3]);
    expect(out.excluded.map((e) => e.pr)).toEqual([2]);
    expect(out.reason).toContain('member dropped #2');
  });

  test('a dropped member combined with a moved head and a moved base names every cause', () => {
    const out = settleBatch({ members: three, target_branch: 'main', batch_base: base, base_now: hex('c'), dropped: [2], batch: 'green', batch_heads: { ...heads(three), 3: hex('older') } });
    expect(out.merge).toEqual([]);
    expect(out.verify_singly).toEqual([1, 3]);
    expect(out.reason).toContain('head moved on #3');
    expect(out.reason).toContain('base moved');
    expect(out.reason).toContain('member dropped #2');
  });

  test('dropping one of two members leaves no batch', () => {
    const two = [cand(1), cand(2)];
    const out = settleBatch({ members: two, target_branch: 'main', batch_base: base, base_now: base, dropped: [2], batch: 'green', batch_heads: heads(two) });
    expect(out.merge).toEqual([]);
    expect(out.excluded.map((e) => e.pr)).toEqual([2, 1]);
  });
});
