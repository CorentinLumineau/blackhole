import { describe, expect, test } from 'bun:test';
import { PR_SIZING_DEFAULTS, type PrSizing } from '../pr-sizing.ts';
import { planBatch, resolveBatchVerify, settleBatch, type BatchCandidate } from './batch-verify.ts';

const on: PrSizing = { ...PR_SIZING_DEFAULTS, batch_verify: true, batch_gate_allows: true };
const cand = (pr: number, extra: Partial<BatchCandidate> = {}): BatchCandidate => ({ pr, issue: pr + 1000, head_sha: `sha${pr}`, base: 'main', stacked_on: null, eligible: true, ...extra });
const three = [cand(1), cand(2), cand(3)];
const heads = (members: BatchCandidate[]) => Object.fromEntries(members.map((m) => [m.pr, m.head_sha]));

describe('(a) a green batch on matching heads merges every member', () => {
  test('planBatch batches three eligible PRs', () => {
    const plan = planBatch({ sizing: on, target_branch: 'main', candidates: three });
    expect(plan.mode).toBe('batch');
    expect(plan.members).toEqual([1, 2, 3]);
    expect(plan.excluded).toEqual([]);
  });

  test('settleBatch merges all three', () => {
    const out = settleBatch({ members: three, batch: 'green', batch_heads: heads(three) });
    expect(out.merge).toEqual([1, 2, 3]);
    expect(out.failing).toEqual([]);
    expect(out.verify_singly).toEqual([]);
    expect(out.pending).toEqual([]);
  });
});

describe('(b) a red batch falls back to per-PR verification', () => {
  test('every member verifies singly and nothing merges', () => {
    const out = settleBatch({ members: three, batch: 'red', batch_heads: heads(three) });
    expect(out.verify_singly).toEqual([1, 2, 3]);
    expect(out.merge).toEqual([]);
    expect(out.failing).toEqual([]);
  });
});

describe('(c) singles after a red batch name the failing PR and merge the rest', () => {
  test('merge keeps input order, failing names #2', () => {
    const out = settleBatch({ members: three, batch: 'red', batch_heads: heads(three), singles: { 1: 'green', 2: 'red', 3: 'green' } });
    expect(out.merge).toEqual([1, 3]);
    expect(out.failing).toEqual([2]);
    expect(out.verify_singly).toEqual([]);
    expect(out.reason).toContain('#2');
  });
});

describe('(d) stale-verdict guard: a moved head voids a green batch', () => {
  test('one head moved: no PR merges on the batch, all verify singly', () => {
    const out = settleBatch({ members: three, batch: 'green', batch_heads: { ...heads(three), 2: 'older-sha' } });
    expect(out.merge).toEqual([]);
    expect(out.verify_singly).toEqual([1, 2, 3]);
    expect(out.reason).toContain('#2');
  });

  test('a member with no recorded batch head voids the batch', () => {
    const out = settleBatch({ members: three, batch: 'green', batch_heads: { 1: 'sha1', 2: 'sha2' } });
    expect(out.merge).toEqual([]);
    expect(out.verify_singly).toEqual([1, 2, 3]);
  });

  test('a stale batch still merges a member whose own single is green on its current head', () => {
    const out = settleBatch({ members: three, batch: 'green', batch_heads: { ...heads(three), 2: 'older-sha' }, singles: { 1: 'green', 2: 'green', 3: 'red' } });
    expect(out.merge).toEqual([1, 2]);
    expect(out.failing).toEqual([3]);
  });

  test('a pending batch never merges anything', () => {
    const out = settleBatch({ members: three, batch: 'pending', batch_heads: heads(three) });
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
    const out = settleBatch({ members: three, batch: 'red', batch_heads: heads(three), singles: { 1: 'green', 2: 'pending', 3: 'red' } });
    expect(out.merge).toEqual([1]);
    expect(out.failing).toEqual([3]);
    expect(out.pending).toEqual([2]);
  });

  test('members with no single yet stay in verify_singly while others are settled', () => {
    const out = settleBatch({ members: three, batch: 'red', batch_heads: heads(three), singles: { 1: 'green' } });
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
