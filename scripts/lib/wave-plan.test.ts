import { describe, expect, test } from 'bun:test';
import type { Initiative, QueueIssue } from './campaign-status/types.ts';
import { planWave, type WaveInput, type WavePlan } from './pareto-order.ts';
import { PR_SIZING_DEFAULTS } from './pr-sizing.ts';
import { buildReceipt, checkProposal, type Proposal } from './wave-plan.ts';
import { receiptHolds, unitKeys } from './wave-receipt.ts';

const p = (gain: number, effort: number) => ({ gain, effort, priority: gain * (11 - effort) });
const ready = (extra: QueueIssue = {}): QueueIssue => ({ status: 'ready', ...extra });
const openPr = (n: number, verdict: string | null, extra: QueueIssue = {}): QueueIssue => ({
  status: 'in-flight',
  phase: 'review',
  pr: 100 + n,
  route: {},
  pr_facts: { state: 'open', verdict, mergeable: true, read_at: '2026-12-03T00:00:00.000Z' },
  ...extra,
});
const gates = {
  pace: { verdict: 'ok', reasons: [], wake_at: null },
  usage: { verdict: 'GO', workers: 4, reasons: [], wake_at: null, hours_to_reset: null, weekly_fit: null },
  resource: { verdict: 'go', batch_size: 4, reasons: [] },
} as unknown as Pick<WaveInput, 'pace' | 'usage' | 'resource'>;
const input = (issues: Record<string, QueueIssue>, over: Partial<WaveInput> = {}): WaveInput => ({
  campaigns: [{ repo: 'r', issues }],
  parallelMax: 4,
  ...gates,
  ...over,
});
// A proposal as an orchestrator would write it: the generic chain for every new unit.
const generic = ['plan', 'implement', 'review'];
const unit = (n: number, step = 'plan', chain: string[] = generic) => ({ id: `r#${n}`, step, chain });
const rules = (r: ReturnType<typeof checkProposal>) => r.violations.map((v) => v.rule);
const named = (r: ReturnType<typeof checkProposal>, rule: string) => r.violations.filter((v) => v.rule === rule).flatMap((v) => v.ids);

// Wave 3: 2 fix rounds and 5 other open PRs (delivered, waiting on the owner), 5 new issues behind them.
const wave3 = (): Record<string, QueueIssue> => ({
  '1': openPr(1, 'NEEDS_CHANGES'),
  '2': openPr(2, 'CRITICAL_ISSUES'),
  ...Object.fromEntries([3, 4, 5, 6, 7].map((n) => [String(n), openPr(n, 'LGTM', { notes: 'delivered-at-LGTM (leave-open)' })])),
  ...Object.fromEntries([11, 12, 13, 14, 15].map((n, i) => [String(n), ready({ pareto: p(10 - i, 2) })])),
});

describe('checkProposal R2 drain first', () => {
  test('wave-3 replay: four new units while two fix rounds are left out is refused, naming both', () => {
    const r = checkProposal(input(wave3()), { units: [11, 12, 13, 14].map((n) => unit(n)) });
    expect(r.ok).toBe(false);
    expect(named(r, 'R2').sort()).toEqual(['r#1', 'r#2']);
    expect(r.expected.units.map((u) => u.id)).toEqual(['r#1', 'r#2', 'r#11', 'r#12']);
  });

  test('the expected plan itself, passed verbatim, is accepted', () => {
    const plan = planWave(input(wave3()));
    expect(checkProposal(input(wave3()), { units: plan.units, actions: plan.actions })).toMatchObject({ ok: true, violations: [] });
  });
});

describe('checkProposal accepts what planWave prints', () => {
  test('a drain unit held peer-claim is not a drain-first breach (#2901)', () => {
    const wave: WaveInput = { ...input({}), campaigns: [{ repo: 'r', issues: { '1': openPr(1, 'NEEDS_CHANGES'), '2': ready({ pareto: p(8, 5) }) }, peerClaims: { '1': 'sess_peer' } }] };
    const plan = planWave(wave);
    expect(plan.units.map((u) => u.id)).toEqual(['r#2']);
    expect(checkProposal(wave, { units: plan.units, actions: plan.actions }).violations).toEqual([]);
  });

  test('random queues: plan then check is ok, whatever is held', () => {
    let seed = 2901;
    const rand = (n: number): number => {
      seed = (seed * 48271) % 2147483647;
      return seed % n;
    };
    const pick = <T>(xs: readonly T[]): T => xs[rand(xs.length)];
    const maybe = <T extends object>(oneIn: number, v: T): T | Record<string, never> => (rand(oneIn) === 0 ? v : {});
    const notes = ['awaiting-ruling-recheck', 'blocked-escalated:Permanent:ci', 'merge-order cycle with #9', 'waiting-on-trunk-fix', 'another lane: in-progress:cursor', 'needs-chef', 'ci-red', 'restack', 'label-missing'];
    const paths = () => maybe(3, { touch_paths: [`src/${pick(['a', 'b', 'h1', 'h2'])}/x.ts`] });
    const issue = (n: number): QueueIssue => {
      const common: QueueIssue = { ...paths(), ...maybe(6, { notes: pick(notes), status: 'blocked' }), ...maybe(12, { migration_slot: true }) };
      if (rand(2) === 0) {
        return {
          ...openPr(n, pick([null, 'LGTM', 'NEEDS_CHANGES'])),
          ...maybe(4, { pr: 200 }),
          ...common,
          ...maybe(10, { route: undefined }),
          ...maybe(10, { dispatch: { receipt_id: 'r', role: 'implementer', step: 'fix-round', at: 't' } }),
          ...maybe(12, { merge_hold: true }),
          ...maybe(6, { ci_watch: { pr: 200, head: 'sha', state: pick(['awaiting-ci', 'ready', 'needs-fix'] as const), awaiting_since: 't', settled_at: null } }),
          ...maybe(12, { pr_facts: { state: 'unknown' as const, verdict: null, mergeable: null, read_at: 't' } }),
        };
      }
      return ready({
        ...maybe(1, { pareto: p(1 + rand(10), 1 + rand(10)) }),
        ...maybe(12, { pareto: undefined }),
        ...maybe(4, { phase: pick(['plan', 'implement', 'review', 'loop']) }),
        ...maybe(8, { depends_on: [1 + rand(8)] }),
        ...maybe(12, { route: { needs_split: true } }),
        ...common,
      });
    };
    const reasons = new Set<string>();
    for (let round = 0; round < 2000; round++) {
      const campaigns: WaveInput['campaigns'] = Array.from({ length: 1 + rand(2) }, (_, r) => {
        const numbers = Array.from({ length: 1 + rand(9) }, (_, i) => i + 1);
        const issues = Object.fromEntries(numbers.map((n) => [String(n), issue(n)]));
        const milestone = (id: string, own: number[], depends_on: string[] = []) => ({ id, issues: own, depends_on, status: 'pending' as const });
        return {
          repo: `r${r}`,
          issues,
          hotFiles: ['src/h1/x.ts', 'src/h2/x.ts'],
          ...maybe(3, { peerClaims: { [String(pick(numbers))]: 'sess_peer', [String(pick(numbers))]: 'sess_peer' } }),
          ...maybe(3, { openPrCap: 1 + rand(3) }),
          ...maybe(3, { initiatives: { a: { topic: 't', status: 'active' as const, milestones: [milestone('M1', numbers.slice(0, 3)), milestone('M2', numbers.slice(3, 5), ['M1'])] } } }),
        };
      });
      const wave: WaveInput = {
        campaigns,
        ...gates,
        parallelMax: 1 + rand(6),
        ...maybe(4, { resource: { verdict: 'defer', batch_size: 0, reasons: [] } as unknown as WaveInput['resource'] }),
        ...maybe(4, { resource: { verdict: 'go', batch_size: 1, reasons: [] } as unknown as WaveInput['resource'] }),
        ...maybe(8, { usage: { ...gates.usage, verdict: 'NO-NEW-STARTS' } as WaveInput['usage'] }),
        ...maybe(8, { verdictFor: () => ({ ok: false, reasons: ['no plan'] }) }),
        ...maybe(3, { sizing: { ...PR_SIZING_DEFAULTS, mode: 'milestone' as const, consumer_gate_ready: true, ac_tag_pattern: 'x' } }),
      };
      const plan = planWave(wave);
      for (const h of plan.held) reasons.add(h.reason);
      const r = checkProposal(wave, { units: plan.units, actions: plan.actions });
      expect({ round, violations: r.violations }).toEqual({ round, violations: [] });
    }
    expect([...reasons].sort()).toEqual(
      ['awaiting-ci', 'dispatch-refused', 'foreign', 'grouped', 'hot-file', 'migration-slot', 'milestone-dependency', 'milestone-mismatch', 'no-new-starts', 'no-next-step', 'no-slot', 'open-pr-cap', 'overlap', 'owner', 'owner-merge', 'park', 'peer-claim', 'pr-state-unknown', 'running', 'trunk-fix', 'unmet-dependency', 'unscored'],
    );
  });
});

// Wave 4: the resource gate defers, two LGTM PRs wait for artifact promotion, four new router units compete.
const wave4 = (): Record<string, QueueIssue> => ({
  '1': openPr(1, 'LGTM', { notes: 'artifact-unpromoted' }),
  '2': openPr(2, 'LGTM', { notes: 'artifact-unpromoted' }),
  ...Object.fromEntries([21, 22, 23, 24].map((n, i) => [String(n), ready({ pareto: p(9 - i, 2) })])),
});
const defer = { resource: { verdict: 'defer', batch_size: 0, reasons: [] } } as unknown as Partial<WaveInput>;

describe('checkProposal wave-4 replay', () => {
  test('router units while promote-artifact drain is pending is refused under defer', () => {
    const r = checkProposal(input(wave4(), defer), { units: [21, 22, 23, 24].map((n) => unit(n)) });
    expect(r.ok).toBe(false);
    expect(named(r, 'R2').sort()).toEqual(['r#1', 'r#2']);
  });

  test('the light drain proposal passes', () => {
    const r = checkProposal(input(wave4(), defer), { units: [unit(1, 'promote-artifact', ['promote-artifact']), unit(2, 'promote-artifact', ['promote-artifact'])] });
    expect(r).toMatchObject({ ok: true, violations: [] });
  });
});

describe('checkProposal R2 against R4 test slots', () => {
  test('a heavy drain item deferred for test slots does not make a new light unit a drain-first breach', () => {
    const issues: Record<string, QueueIssue> = {
      '1': openPr(1, 'NEEDS_CHANGES'),
      '2': openPr(2, 'NEEDS_CHANGES'),
      '3': ready({ pareto: p(9, 2) }),
    };
    const gated = input(issues, { resource: { verdict: 'go', batch_size: 1, reasons: [] } } as unknown as Partial<WaveInput>);
    const expected = planWave(gated);
    expect(expected.deferred.length).toBeGreaterThan(0);
    const r = checkProposal(gated, { units: [...expected.units.filter((u) => u.id !== 'r#3'), unit(3)] });
    expect(rules(r)).not.toContain('R2');
  });
});

describe('checkProposal R1, R3, R4, R5', () => {
  test('R5: the generic chain on a needs_design issue is refused with the expected chain', () => {
    const issues = { '5': ready({ pareto: p(9, 2), route: { needs_design: true } }) };
    const r = checkProposal(input(issues), { units: [unit(5)] });
    expect(rules(r)).toEqual(['R5']);
    expect(r.violations[0].message).toContain('design, plan, implement, review');
    expect(checkProposal(input(issues), { units: [unit(5, 'design', ['design', 'plan', 'implement', 'review'])] }).ok).toBe(true);
  });

  test('R5: a unit with no chain is refused', () => {
    const r = checkProposal(input({ '5': ready({ pareto: p(9, 2) }) }), { units: [{ id: 'r#5' }] });
    expect(rules(r)).toEqual(['R5']);
  });

  test('R3: skipping the top-ranked issue without a reason is refused; a closed reason passes', () => {
    const issues = { '1': ready({ pareto: p(10, 1) }), '2': ready({ pareto: p(5, 5) }) };
    const r = checkProposal(input(issues, { parallelMax: 1 }), { units: [unit(2)] });
    expect(named(r, 'R3')).toEqual(['r#1']);
    expect(checkProposal(input(issues, { parallelMax: 1 }), { units: [unit(2)], skips: [{ id: 'r#1', reason: 'peer-claim' }] }).ok).toBe(true);
  });

  describe('R3: the printed plan less a declared skip', () => {
    const issues = (count: number, extra: QueueIssue = {}) => Object.fromEntries(Array.from({ length: count }, (_, i) => [String(i + 1), ready({ pareto: p(8, 5), ...extra })]));
    const claimed = (id: string) => [{ id, reason: 'peer-claim' }];
    const row = (id: string) => ({ id, step: 'plan', chain: generic });

    test('is accepted for every unit that can be skipped, whatever takes its slot', () => {
      const at = (dir: string) => ({ touch_paths: [`src/${dir}/x.ts`] });
      const shapes: Array<Partial<WaveInput>> = [
        { campaigns: [{ repo: 'r0', issues: issues(2) }, { repo: 'r1', issues: issues(1) }], parallelMax: 2 },
        { campaigns: [{ repo: 'r0', issues: issues(6) }, { repo: 'r1', issues: issues(3) }, { repo: 'r2', issues: issues(1) }], parallelMax: 5 },
        { campaigns: [{ repo: 'r0', issues: issues(4), openPrCap: 2 }, { repo: 'r1', issues: issues(4) }], parallelMax: 4 },
        // #2 waits behind #1 and #3 behind #2: with #1 gone, #2 would take the place of #3.
        { campaigns: [{ repo: 'r0', issues: { '1': ready({ pareto: p(9, 1), ...at('a') }), '2': ready({ pareto: p(8, 1), touch_paths: ['src/a/x.ts', 'src/b/x.ts'] }), '3': ready({ pareto: p(7, 1), ...at('b') }) } }], parallelMax: 3 },
      ];
      for (const over of shapes) {
        const units = planWave(input({}, over)).units;
        expect(units.length).toBeGreaterThan(1);
        for (const gone of units) expect(checkProposal(input({}, over), { units: units.filter((u) => u !== gone), skips: claimed(gone.id) }).violations).toEqual([]);
      }
    });

    test('does not cover a unit the plan did not print: that one needs its place in the new order', () => {
      const over = { campaigns: [{ repo: 'r0', issues: issues(2) }, { repo: 'r1', issues: issues(2) }], parallelMax: 2 };
      expect(planWave(input({}, over)).units.map((u) => u.id)).toEqual(['r0#1', 'r1#1']);
      expect(checkProposal(input({}, over), { units: [row('r0#2'), row('r1#1')], skips: claimed('r0#1') }).ok).toBe(true);
      expect(named(checkProposal(input({}, over), { units: [row('r1#1'), row('r1#2')], skips: claimed('r0#1') }), 'R3')).toEqual(['r0#2']);
    });

    test('still names a printed unit that is left out without a reason, and refuses a unit both proposed and skipped', () => {
      const over = { campaigns: [{ repo: 'r0', issues: issues(3) }], parallelMax: 3 };
      expect(named(checkProposal(input({}, over), { units: [row('r0#3')], skips: claimed('r0#1') }), 'R3')).toEqual(['r0#2']);
      expect(rules(checkProposal(input({}, over), { units: [row('r0#1'), row('r0#2')], skips: claimed('r0#1') }))).toContain('R1');
    });
  });

  test('R3: a skip reason outside the closed set is refused', () => {
    const issues = { '1': ready({ pareto: p(10, 1) }), '2': ready({ pareto: p(5, 5) }) };
    const r = checkProposal(input(issues, { parallelMax: 1 }), { units: [unit(2)], skips: [{ id: 'r#1', reason: 'looks hard' }] });
    expect(rules(r)).toContain('R3');
  });

  test('R4: more units than slots, and a heavy step under defer, are refused', () => {
    const issues = { '1': ready({ pareto: p(9, 2) }), '2': ready({ pareto: p(8, 2) }) };
    expect(rules(checkProposal(input(issues, { parallelMax: 1 }), { units: [unit(1), unit(2)] }))).toContain('R4');
    const heavy = { '1': ready({ pareto: p(9, 2), phase: 'implement' }) };
    const r = checkProposal(input(heavy, defer), { units: [unit(1, 'implement')] });
    expect(rules(r)).toContain('R4');
  });

  test('R1: a held or unknown unit and an action the plan does not hold are refused', () => {
    const issues = { '1': ready({ pareto: p(9, 2), notes: 'awaiting-user-clarification' }) };
    expect(named(checkProposal(input(issues), { units: [unit(1)] }), 'R1')).toEqual(['r#1']);
    expect(named(checkProposal(input(issues), { units: [unit(9)] }), 'R1')).toEqual(['r#9']);
    expect(named(checkProposal(input(issues), { units: [], actions: [{ id: 'r#1', action: 'merge-gate' }] }), 'R1')).toEqual(['r#1']);
  });
});

describe('buildReceipt', () => {
  const at = '2026-12-03T12:00:00.000Z';
  const plan = (): WavePlan => planWave(input(wave3()));

  test('holds exactly the approved proposal and the slot arithmetic of the plan', () => {
    const issues = wave3();
    const proposal: Proposal = {
      units: [unit(1, 'fix-round', ['fix-round'])],
      actions: [{ id: 'r#3', action: 'merge-gate' }],
      skips: [{ id: 'r#2', reason: 'owner-instruction' }],
    };
    const receipt = buildReceipt(input(issues), proposal, plan(), at);
    expect(receipt.units).toEqual([{ id: 'r#1', step: 'fix-round', chain: ['fix-round'] }]);
    expect(receipt.actions).toEqual([{ id: 'r#3', action: 'merge-gate' }]);
    expect(receipt.held).toEqual([{ id: 'r#2', reason: 'owner-instruction' }]);
    expect(receipt.slots).toEqual({ slots: 4, test_slots: 4, light_only: false });
    expect(receipt.at).toBe(at);
  });

  test('light_only and test_slots come from the plan, not from a field of the proposal', () => {
    const issues = wave4();
    const deferred = input(issues, defer);
    const receipt = buildReceipt(deferred, { units: [] }, planWave(deferred), at);
    expect(receipt.slots).toMatchObject({ test_slots: 0, light_only: true });
  });

  test('the digest is canonical: key order of the inputs does not change it', () => {
    const reorder = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).reverse());
    const a = input(wave3());
    const b = { ...a, pace: reorder(a.pace as never), usage: reorder(a.usage as never), resource: reorder(a.resource as never) } as WaveInput;
    const proposal: Proposal = { units: [unit(1, 'fix-round', ['fix-round'])] };
    const ra = buildReceipt(a, proposal, plan(), at);
    const rb = buildReceipt(b, proposal, plan(), at);
    expect(rb.inputs_digest).toBe(ra.inputs_digest);
    expect(rb.receipt_id).toBe(ra.receipt_id);
  });

  test('a gh-budget verdict joins the digest only when given, so a run without it keeps its id', () => {
    const proposal: Proposal = { units: [unit(1, 'fix-round', ['fix-round'])] };
    const without = buildReceipt(input(wave3()), proposal, plan(), at);
    const withNull = buildReceipt({ ...input(wave3()), ghBudget: null }, proposal, plan(), at);
    const withBudget = buildReceipt({ ...input(wave3()), ghBudget: { verdict: 'stop', reset: null } }, proposal, plan(), at);
    expect(withNull.inputs_digest).toBe(without.inputs_digest);
    expect(withNull.receipt_id).toBe(without.receipt_id);
    expect(withBudget.inputs_digest).not.toBe(without.inputs_digest);
    expect(withBudget.receipt_id).not.toBe(without.receipt_id);
  });

  test('the id changes with the approved set and with the inputs, not with the time', () => {
    const a = buildReceipt(input(wave3()), { units: [unit(1, 'fix-round', ['fix-round'])] }, plan(), at);
    const b = buildReceipt(input(wave3()), { units: [unit(1, 'fix-round', ['fix-round']), unit(2, 'fix-round', ['fix-round'])] }, plan(), at);
    const moved = { ...wave3(), '11': ready({ pareto: p(1, 9) }) };
    const c = buildReceipt(input(moved), { units: [unit(1, 'fix-round', ['fix-round'])] }, planWave(input(moved)), at);
    expect(a.receipt_id).toMatch(/^[0-9a-f]{64}$/);
    expect(new Set([a.receipt_id, b.receipt_id, c.receipt_id]).size).toBe(3);
    expect(buildReceipt(input(wave3()), { units: [unit(1, 'fix-round', ['fix-round'])] }, plan(), '2027-01-01T00:00:00.000Z').receipt_id).toBe(a.receipt_id);
  });

  describe('the recorded instruction behind an owner-instruction skip', () => {
    const words = '2026-12-30 Leave issue 2 to me';
    const receiptOf = (skips: Proposal['skips'], ownerInstructions?: ReadonlyMap<string, string>) =>
      buildReceipt(input(wave3(), ownerInstructions ? { ownerInstructions } : {}), { units: [unit(1, 'fix-round', ['fix-round'])], skips }, plan(), at);

    test('is quoted in the held row and is part of the receipt id, not of the inputs digest', () => {
      const quoted = receiptOf([{ id: 'r#2', reason: 'owner-instruction' }], new Map([['r#2', words]]));
      const bare = receiptOf([{ id: 'r#2', reason: 'owner-instruction' }]);
      expect(quoted.held).toEqual([{ id: 'r#2', reason: 'owner-instruction', ref: words }]);
      expect(quoted.inputs_digest).toBe(bare.inputs_digest);
      expect(quoted.receipt_id).not.toBe(bare.receipt_id);
    });

    test('is never taken from the proposal', () => {
      const typed = [{ id: 'r#2', reason: 'owner-instruction', ref: 'the owner said so' }];
      expect(receiptOf(typed).held).toEqual([{ id: 'r#2', reason: 'owner-instruction' }]);
      expect(receiptOf(typed, new Map([['r#2', words]])).held).toEqual([{ id: 'r#2', reason: 'owner-instruction', ref: words }]);
    });

    test('is not quoted for another reason, and one on an issue not skipped changes no id', () => {
      const map = new Map([['r#2', words]]);
      expect(receiptOf([{ id: 'r#2', reason: 'peer-claim' }], map).held).toEqual([{ id: 'r#2', reason: 'peer-claim' }]);
      expect(receiptOf([], map).receipt_id).toBe(receiptOf([]).receipt_id);
    });
  });
});

describe('checkProposal R6 oversized unit', () => {
  const sized = { '1': ready({ size: 'size:xl', ac_count: 20, pareto: p(9, 2) }) };
  const over = { 'r#1': { files: 13, domains: 4, tasks: 13 } };
  const ctx = { sizing: PR_SIZING_DEFAULTS, plans: over };

  test('one issue whose plan is over budget is not refused at implement', () => {
    expect(rules(checkProposal(input(sized), { units: [unit(1, 'implement')] }, ctx))).not.toContain('R6');
  });

  test('a lone size:xl with no plan is not refused on its label', () => {
    expect(rules(checkProposal(input(sized), { units: [unit(1, 'implement')] }, { sizing: PR_SIZING_DEFAULTS }))).not.toContain('R6');
  });

  test('without a size context R6 does not run', () => {
    expect(rules(checkProposal(input(sized), { units: [unit(1, 'implement')] }))).not.toContain('R6');
  });
});

describe('adopted PR drain unit (#2141)', () => {
  const adoptedNeedsChanges = (): Record<string, QueueIssue> => ({
    '9': openPr(9, 'NEEDS_CHANGES', { status: 'blocked', adopted: { pr: 109, head_ref: 'stitch/x', at: '2026-12-10T00:00:00.000Z', stage: 'plan' } }),
  });

  test('plans a planner step instead of an unsatisfiable fix-round', () => {
    const plan = planWave(input(adoptedNeedsChanges()));
    expect(plan.units.map((u) => ({ id: u.id, step: u.step }))).toEqual([{ id: 'r#9', step: 'plan' }]);
  });

  test('the plan unit passes checkProposal and its receipt binds the planner, not the implementer', () => {
    const wave = input(adoptedNeedsChanges());
    const plan = planWave(wave);
    const proposal = { units: plan.units, actions: plan.actions };
    expect(checkProposal(wave, proposal)).toMatchObject({ ok: true, violations: [] });
    const receipt = buildReceipt(wave, proposal, plan, '2026-12-10T00:00:00.000Z');
    const keys = unitKeys('/x/r/.blackhole', 9, receipt);
    expect(receiptHolds(receipt, keys, 'planner', 'plan')).toBe(true);
    expect(receiptHolds(receipt, keys, 'implementer', 'plan')).toBe(false);
  });
});

describe('checkProposal on a milestone unit', () => {
  const item = (): QueueIssue => ready({ pareto: p(8, 5), ac_count: 2, size: 'size:s' });
  const section = (n: number): Record<string, Initiative> => ({
    a: { topic: 't', status: 'active', milestones: [{ id: 'M1', issues: Array.from({ length: n }, (_, i) => i + 1), status: 'pending' }] },
  });
  const milestoneInput = (n: number): WaveInput => ({
    ...input(Object.fromEntries(Array.from({ length: n }, (_, i) => [String(i + 1), item()]))),
    campaigns: [{ repo: 'r', issues: Object.fromEntries(Array.from({ length: n }, (_, i) => [String(i + 1), item()])), initiatives: section(n) }],
  });
  const ctx = { sizing: PR_SIZING_DEFAULTS };
  const at = '2026-12-03T12:00:00.000Z';

  test('six issues without a claimed initiative are refused at implement on max_issues, allowed at plan', () => {
    const wide = milestoneInput(6);
    expect(rules(checkProposal(wide, { units: [unit(1, 'plan')] }, ctx))).not.toContain('R6');
    const staged = { ...wide, campaigns: [{ ...wide.campaigns[0], issues: Object.fromEntries(Object.entries(wide.campaigns[0].issues).map(([k, v]) => [k, { ...v, phase: 'plan' }])) }] };
    const refused = checkProposal(staged, { units: [unit(1, 'implement')] }, ctx);
    expect(refused.violations.filter((v) => v.rule === 'R6').map((v) => v.message).join('\n')).toContain('max_issues');
  });

  test('a three-issue milestone within budget passes R6', () => {
    expect(rules(checkProposal(milestoneInput(3), { units: [unit(1, 'plan')] }, ctx))).not.toContain('R6');
  });

  test('skipping the members a claim did not get leaves a unit of the rest, keyed by its new lead', () => {
    const skips = [{ id: 'r#1', reason: 'peer-claim' }];
    const r = checkProposal(milestoneInput(3), { units: [unit(2, 'plan')], skips }, ctx);
    expect(r).toMatchObject({ ok: true, violations: [] });
    expect(r.expected.units.map((u) => [u.id, u.members])).toEqual([['r#2', [2, 3]]]);
  });

  test('a proposal listing a held member beside its lead is refused as one unit', () => {
    const r = checkProposal(milestoneInput(3), { units: [unit(1, 'plan'), unit(2, 'plan')] }, ctx);
    expect(r.violations.filter((v) => v.rule === 'R6').map((v) => v.message).join('\n')).toContain('should be one unit');
  });

  test('R5: a chain that differs from the lead route chain is refused', () => {
    const r = checkProposal(milestoneInput(3), { units: [unit(1, 'plan', ['plan', 'implement'])] }, ctx);
    expect(named(r, 'R5')).toEqual(['r#1']);
  });

  test('the receipt carries the milestone members', () => {
    const wide = milestoneInput(3);
    const expected = planWave({ ...wide, sizing: PR_SIZING_DEFAULTS });
    expect(buildReceipt(wide, { units: [unit(1, 'plan')] }, expected, at).units[0].members).toEqual([1, 2, 3]);
  });
});

describe('checkProposal R6 per-initiative budget', () => {
  // A three-issue milestone unit led by #1; `tagged` sets the queue's initiative fields on every member.
  const milestone = (tagged: boolean, members = [1, 2, 3]): WaveInput => {
    const issues = Object.fromEntries(members.map((n) => [String(n), ready({ pareto: p(8, 5), ac_count: 2, size: 'size:s', ...(tagged ? { initiative: 'a', milestone_id: 'M1' } : {}) })]));
    const initiatives: Record<string, Initiative> = { a: { topic: 't', status: 'active', milestones: [{ id: 'M1', issues: members, status: 'pending' }] } };
    return { ...input(issues), campaigns: [{ repo: 'r', issues, initiatives }] };
  };
  const sizingWith = (override: Record<string, number>) => ({ ...PR_SIZING_DEFAULTS, initiatives: { a: override } });
  const r6 = (sizing: typeof PR_SIZING_DEFAULTS, tagged: boolean, plans?: Record<string, { files: number; domains: number; tasks: number }>) =>
    checkProposal(milestone(tagged), { units: [unit(1, 'implement')] }, { sizing, plans }).violations.filter((v) => v.rule === 'R6').map((v) => v.message).join('\n');
  const wide = { 'r#1': { files: 14, domains: 1, tasks: 1 } };

  test('a claimed milestone is held to its lines, not to its number of issues or criteria', () => {
    const at = (count: number, tagged: boolean) =>
      checkProposal(milestone(tagged, Array.from({ length: count }, (_, i) => i + 1)), { units: [unit(1, 'implement')] }, { sizing: PR_SIZING_DEFAULTS }).violations.filter((v) => v.rule === 'R6').map((v) => v.message).join('\n');
    expect(at(7, true)).toBe('');
    expect(at(7, false)).toContain('max_issues');
    expect(at(7, false)).toContain('max_criteria');
    expect(at(8, true)).toContain('max_loc');
  });

  test('a group whose plan is over budget is refused at implement, naming R6 and the budget, and not at the plan step', () => {
    const plans = { 'r#1': { files: 13, domains: 4, tasks: 61 } };
    const at = (step: string) => checkProposal(milestone(true), { units: [unit(1, step)] }, { sizing: PR_SIZING_DEFAULTS, plans });
    expect(named(at('implement'), 'R6')).toEqual(['r#1', 'r#1', 'r#1']);
    for (const budget of ['max_files', 'max_domains', 'max_criteria']) expect(r6(PR_SIZING_DEFAULTS, true, plans)).toContain(budget);
    expect(rules(at('plan'))).not.toContain('R6');
  });

  test('a group may hold more plan tasks than the limit of one issue', () => {
    expect(r6(PR_SIZING_DEFAULTS, true, { 'r#1': { files: 1, domains: 1, tasks: 13 } })).toBe('');
  });

  test('a milestone of one issue is not refused on its plan', () => {
    const plans = { 'r#1': { files: 13, domains: 4, tasks: 13 } };
    expect(rules(checkProposal(milestone(true, [1]), { units: [unit(1, 'implement')] }, { sizing: PR_SIZING_DEFAULTS, plans }))).not.toContain('R6');
  });

  test('a tighter override refuses a unit the global budget accepts', () => {
    expect(r6(PR_SIZING_DEFAULTS, true)).not.toContain('max_issues');
    expect(r6(sizingWith({ max_issues: 2 }), true)).toContain('max_issues');
  });

  test('a looser override accepts a plan the global budget refuses', () => {
    expect(r6(PR_SIZING_DEFAULTS, true, wide)).toContain('max_files');
    expect(r6(sizingWith({ max_files: 16 }), true, wide)).not.toContain('max_files');
  });

  test('a lead without an initiative is judged by the global budget whatever the overrides say', () => {
    expect(r6(sizingWith({ max_files: 16, max_issues: 2 }), false, wide)).toContain('max_files');
    expect(r6(sizingWith({ max_issues: 2 }), false)).not.toContain('max_issues');
  });
});

describe('checkProposal: one pull request that closes several issues', () => {
  const pr50 = { status: 'in-flight', phase: 'review', pr: 50, route: {}, pr_facts: { state: 'open', verdict: 'NEEDS_CHANGES', mergeable: true, read_at: '2026-12-02T00:00:00.000Z' } };
  const campaigns = [{ repo: 'r', issues: { '1': pr50, '2': pr50, '3': { status: 'ready', phase: 'handle', route: {}, touch_paths: ['src/c/**'] } } }] as unknown as WaveInput['campaigns'];
  const input: WaveInput = { campaigns, parallelMax: 3 };
  const fix = (n: number) => ({ id: `r#${n}`, step: 'fix-round', chain: ['fix-round'] });
  const messages = (...units: Array<{ id: string; step: string; chain: string[] }>) => checkProposal(input, { units }).violations.map((v) => `${v.rule} ${v.message}`);

  test('accepts one worker for it', () => {
    expect(messages(fix(1))).toEqual([]);
  });

  test('refuses a second one, and names the issue that carries it', () => {
    expect(messages(fix(1), fix(2))).toEqual(['R1 r#2 cannot run now: held (grouped: r#1)']);
    expect(messages(fix(2))).toContain('R1 r#2 cannot run now: held (grouped: r#1)');
  });

  test('refuses it once when the sizes are checked too', () => {
    expect(rules(checkProposal(input, { units: [fix(1), fix(2)] }, { sizing: PR_SIZING_DEFAULTS }))).toEqual(['R6']);
  });
});
