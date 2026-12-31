import { describe, expect, test } from 'bun:test';
import type { Initiative, QueueIssue } from './campaign-status/types.ts';
import { planWave, type WaveInput } from './pareto-order.ts';
import { PR_SIZING_DEFAULTS } from './pr-sizing.ts';
import {
  buildProposalCheckContext,
  checkR1Availability,
  checkR2DrainFirst,
  checkR3ParetoOrder,
  checkR4Slots,
  checkR5Chains,
  checkR6UnitSizing,
  passedOver,
  type Proposal,
  type SizeContext,
} from './wave-plan-rules.ts';
import { checkProposal } from './wave-plan.ts';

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
const makeInput = (issues: Record<string, QueueIssue>, over: Partial<WaveInput> = {}): WaveInput => ({
  campaigns: [{ repo: 'r', issues }],
  parallelMax: 4,
  ...gates,
  ...over,
});
const generic = ['plan', 'implement', 'review'];
const unit = (n: number, step = 'plan', chain: string[] = generic) => ({ id: `r#${n}`, step, chain });
const ctxFor = (input: WaveInput, proposal: Proposal, size?: SizeContext) => {
  const expected = planWave({ ...input, sizing: input.sizing ?? size?.sizing });
  return buildProposalCheckContext(input, proposal, expected, size);
};

describe('buildProposalCheckContext & passedOver', () => {
  test('indexes units, held reasons, grouped leads, deferred units, ids, and skips', () => {
    const pr50 = openPr(1, 'NEEDS_CHANGES', { pr: 50 });
    const input = makeInput(
      {
        '1': pr50,
        '2': pr50,
        '3': ready({ pareto: p(9, 2), notes: 'awaiting-user-clarification' }),
        '4': ready({ pareto: p(8, 2), phase: 'implement' }),
      },
      { resource: { verdict: 'defer', batch_size: 0, reasons: [] } as unknown as WaveInput['resource'] },
    );
    const proposal: Proposal = { units: [unit(1, 'fix-round', ['fix-round'])], skips: [{ id: 'r#3', reason: 'clarify-pending' }] };
    const ctx = ctxFor(input, proposal);
    expect(ctx.ids).toEqual(['r#1']);
    expect(ctx.skips).toEqual([{ id: 'r#3', reason: 'clarify-pending' }]);
    expect(ctx.heldBy.get('r#2')).toBe('grouped');
    expect(ctx.leadOf.get('r#2')).toBe('r#1');
    expect(ctx.heldBy.get('r#3')).toBe('owner');
    expect(ctx.deferred.has('r#4')).toBe(true);
  });

  test('passedOver returns higher-ranked planned and no-slot units not in ids', () => {
    const input = makeInput(
      { '1': ready({ pareto: p(10, 1) }), '2': ready({ pareto: p(8, 1) }), '3': ready({ pareto: p(6, 1) }) },
      { parallelMax: 1 },
    );
    const plan = planWave(input);
    expect(passedOver(plan, ['r#3'])).toEqual(['r#1', 'r#2']);
    expect(passedOver(plan, ['r#1'])).toEqual([]);
  });
});

describe('checkR1Availability', () => {
  test('reports duplicate unit ids, unknown units, held units, and unplanned actions', () => {
    const input = makeInput({
      '1': ready({ pareto: p(9, 2) }),
      '2': ready({ pareto: p(8, 2), notes: 'awaiting-user-clarification' }),
    });
    const ctx = ctxFor(input, {
      units: [unit(1), unit(1), unit(2), unit(99)],
      actions: [{ id: 'r#1', action: 'merge-gate' }],
    });
    const vs = checkR1Availability(ctx);
    expect(vs.map((v) => v.rule)).toEqual(['R1', 'R1', 'R1', 'R1']);
    expect(vs[0]).toEqual({ rule: 'R1', ids: ['r#1'], message: 'unit proposed twice: r#1' });
    expect(vs[1].message).toBe('r#2 cannot run now: held (owner)');
    expect(vs[2].message).toBe('r#99 cannot run now: not a unit of the plan');
    expect(vs[3].message).toBe('r#1 has no merge-gate action in the plan');
  });

  test('defers grouped-with-lead reporting to R6 when size context is present', () => {
    const pr50 = openPr(1, 'NEEDS_CHANGES', { pr: 50 });
    const input = makeInput({ '1': pr50, '2': pr50 });
    const proposal: Proposal = { units: [unit(1, 'fix-round', ['fix-round']), unit(2, 'fix-round', ['fix-round'])] };
    expect(checkR1Availability(ctxFor(input, proposal))).toEqual([
      { rule: 'R1', ids: ['r#2'], message: 'r#2 cannot run now: held (grouped: r#1)' },
    ]);
    expect(checkR1Availability(ctxFor(input, proposal, { sizing: PR_SIZING_DEFAULTS }))).toEqual([]);
  });

  test('does not report no-slot or deferred units (handled by R4)', () => {
    const input = makeInput(
      { '1': ready({ pareto: p(9, 2) }), '2': ready({ pareto: p(8, 2) }), '3': ready({ pareto: p(7, 2), phase: 'implement' }) },
      { parallelMax: 1, resource: { verdict: 'defer', batch_size: 0, reasons: [] } as unknown as WaveInput['resource'] },
    );
    const ctx = ctxFor(input, { units: [unit(1), unit(2), unit(3, 'implement')] });
    expect(checkR1Availability(ctx)).toEqual([]);
  });
});

describe('checkR2DrainFirst', () => {
  test('flags new work starting while a spawnable drain item is left out', () => {
    const input = makeInput({ '1': openPr(1, 'NEEDS_CHANGES'), '2': ready({ pareto: p(9, 2) }) });
    const vs = checkR2DrainFirst(ctxFor(input, { units: [unit(2)] }));
    expect(vs).toHaveLength(1);
    expect(vs[0]).toEqual({
      rule: 'R2',
      ids: ['r#1'],
      message: 'drain first: r#1 need a worker and are left out while r#2 start',
    });
  });

  test('ignores drain items that are peer-claimed, deferred, or declared skipped', () => {
    const peerInput: WaveInput = {
      ...makeInput({}),
      campaigns: [{ repo: 'r', issues: { '1': openPr(1, 'NEEDS_CHANGES'), '2': ready({ pareto: p(9, 2) }) }, peerClaims: { '1': 'sess_peer' } }],
    };
    expect(checkR2DrainFirst(ctxFor(peerInput, { units: [unit(2)] }))).toEqual([]);

    const skippedInput = makeInput({ '1': openPr(1, 'NEEDS_CHANGES'), '2': ready({ pareto: p(9, 2) }) });
    expect(checkR2DrainFirst(ctxFor(skippedInput, { units: [unit(2)], skips: [{ id: 'r#1', reason: 'peer-claim' }] }))).toEqual([]);
  });

  test('evaluates each repo queue independently', () => {
    const input: WaveInput = {
      ...makeInput({}),
      campaigns: [
        { repo: 'a', issues: { '1': openPr(1, 'NEEDS_CHANGES') } },
        { repo: 'b', issues: { '1': ready({ pareto: p(9, 2) }) } },
      ],
    };
    expect(checkR2DrainFirst(ctxFor(input, { units: [{ id: 'b#1', step: 'plan', chain: generic }] }))).toEqual([]);
  });
});

describe('checkR3ParetoOrder', () => {
  test('flags invalid skip reasons and unskipped passed-over units', () => {
    const input = makeInput({ '1': ready({ pareto: p(10, 1) }), '2': ready({ pareto: p(8, 1) }), '3': ready({ pareto: p(5, 1) }) }, { parallelMax: 1 });
    const vs = checkR3ParetoOrder(ctxFor(input, { units: [unit(3)], skips: [{ id: 'r#1', reason: 'arbitrary' }] }));
    expect(vs).toHaveLength(2);
    expect(vs[0].message).toContain('skip reason "arbitrary" for r#1 is not one of');
    expect(vs[1]).toEqual({
      rule: 'R3',
      ids: ['r#2'],
      message: 'Pareto order: r#2 rank above a proposed unit and are neither proposed nor skipped with a reason',
    });
  });

  test('accepts a valid Pareto prefix with closed skip reasons', () => {
    const input = makeInput(
      { '1': ready({ pareto: p(10, 1) }), '2': ready({ pareto: p(5, 1) }) },
      { parallelMax: 1, ownerInstructions: new Map([['r#1', '2026-12-30 Leave issue 1']]) },
    );
    expect(checkR3ParetoOrder(ctxFor(input, { units: [unit(2)], skips: [{ id: 'r#1', reason: 'owner-instruction' }] }))).toEqual([]);
  });

  describe('an owner-instruction skip', () => {
    const issues = { '1': ready({ pareto: p(10, 1) }), '2': ready({ pareto: p(5, 1) }) };
    const r3 = (id: unknown, reason: string, ownerInstructions?: ReadonlyMap<string, string>) =>
      checkR3ParetoOrder(
        ctxFor(makeInput(issues, { parallelMax: 1, ...(ownerInstructions ? { ownerInstructions } : {}) }), {
          units: [unit(2)],
          skips: [{ id: 'r#1', reason: 'peer-claim' }, { id: id as string, reason }],
        }),
      );

    test.each<[string, ReadonlyMap<string, string> | undefined]>([
      ['no recorded instruction at all', undefined],
      ['an instruction on another issue', new Map([['r#2', '2026-12-30 Leave issue 2']])],
      ['an instruction on the same number of another repo', new Map([['other#1', '2026-12-30 Leave issue 1']])],
    ])('is refused once with %s, naming the true exits', (_name, map) => {
      const vs = r3('r#1', 'owner-instruction', map);
      expect(vs).toHaveLength(1);
      expect(vs[0]).toMatchObject({ rule: 'R3', ids: ['r#1'] });
      expect(vs[0].message).toContain('owner-instruction for r#1');
      expect(vs[0].message).toContain('decisions.owner_gate.hold_labels');
      expect(vs[0].message).toContain('owner-gated question');
      expect(vs[0].message).not.toContain('campaign-record.ts');
    });

    test('a skip id that is no string is refused, not a crash', () => {
      expect(r3(1, 'owner-instruction', new Map([['r#1', '2026-12-30 Leave issue 1']]))).toHaveLength(1);
    });

    test('the other closed reasons need no record', () => {
      expect(r3('r#1', 'clarify-pending')).toEqual([]);
      expect(r3('r#1', 'peer-claim')).toEqual([]);
    });
  });
});

describe('checkR4Slots', () => {
  test('flags both slot overflow and deferred heavy steps', () => {
    const input = makeInput(
      { '1': ready({ pareto: p(9, 2) }), '2': ready({ pareto: p(8, 2), phase: 'implement' }) },
      { parallelMax: 1, resource: { verdict: 'defer', batch_size: 0, reasons: [] } as unknown as WaveInput['resource'] },
    );
    const vs = checkR4Slots(ctxFor(input, { units: [unit(1), unit(2, 'implement')] }));
    expect(vs.map((v) => v.rule)).toEqual(['R4', 'R4']);
    expect(vs[0]).toEqual({ rule: 'R4', ids: ['r#1', 'r#2'], message: '2 units for 1 slot(s)' });
    expect(vs[1].ids).toEqual(['r#2']);
    expect(vs[1].message).toContain('heavy step deferred: r#2');
  });
});

describe('checkR5Chains', () => {
  test('flags missing chain, mismatched chain, and mismatched next step', () => {
    const input = makeInput({
      '1': ready({ pareto: p(9, 2) }),
      '2': ready({ pareto: p(8, 2), route: { needs_design: true } }),
      '3': ready({ pareto: p(7, 2) }),
    });
    const ctx = ctxFor(input, {
      units: [
        { id: 'r#1' },
        unit(2, 'plan', generic),
        unit(3, 'implement', generic),
        unit(99, 'plan', generic),
      ],
    });
    const vs = checkR5Chains(ctx);
    expect(vs).toEqual([
      { rule: 'R5', ids: ['r#1'], message: 'r#1 chain is missing; its route gives plan, implement, review' },
      { rule: 'R5', ids: ['r#2'], message: 'r#2 chain is plan, implement, review; its route gives design, plan, implement, review' },
      { rule: 'R5', ids: ['r#3'], message: 'r#3 step is implement; the next step is plan' },
    ]);
  });

  test('passes when chain matches and step is omitted or matches', () => {
    const input = makeInput({ '1': ready({ pareto: p(9, 2) }), '2': ready({ pareto: p(8, 2) }) });
    const ctx = ctxFor(input, { units: [{ id: 'r#1', chain: generic }, unit(2, 'plan', generic)] });
    expect(checkR5Chains(ctx)).toEqual([]);
  });
});

describe('checkR6UnitSizing', () => {
  test('returns empty when size context is omitted', () => {
    const input = makeInput({ '1': ready({ size: 'size:xl', ac_count: 20, pareto: p(9, 2) }) });
    expect(checkR6UnitSizing(ctxFor(input, { units: [unit(1, 'implement')] }))).toEqual([]);
  });

  test('flags split grouped milestone members and oversized implement plans', () => {
    const issues: Record<string, QueueIssue> = {
      '1': ready({ pareto: p(8, 5), ac_count: 2, size: 'size:s', initiative: 'a', milestone_id: 'M1' }),
      '2': ready({ pareto: p(8, 5), ac_count: 2, size: 'size:s', initiative: 'a', milestone_id: 'M1' }),
    };
    const initiatives: Record<string, Initiative> = { a: { topic: 't', status: 'active', milestones: [{ id: 'M1', issues: [1, 2], status: 'pending' }] } };
    const input: WaveInput = { ...makeInput(issues), campaigns: [{ repo: 'r', issues, initiatives }] };
    const size: SizeContext = {
      sizing: { ...PR_SIZING_DEFAULTS, initiatives: { a: { max_files: 5 } } },
      plans: { 'r#1': { files: 8, domains: 1, tasks: 2 } },
    };
    const vs = checkR6UnitSizing(ctxFor(input, { units: [unit(1, 'implement'), unit(2, 'implement')] }, size));
    expect(vs.map((v) => v.rule)).toEqual(['R6', 'R6']);
    expect(vs[0]).toEqual({ rule: 'R6', ids: ['r#1', 'r#2'], message: 'r#1 and r#2 should be one unit: propose r#1 with its members' });
    expect(vs[1].ids).toEqual(['r#1']);
    expect(vs[1].message).toContain('max_files');
  });
});

describe('checkProposal coordinator equivalence', () => {
  test('emits violations in exact R1..R6 order matching direct per-rule validators', () => {
    const grouped = { pareto: p(4, 1), phase: 'implement', initiative: 'a', milestone_id: 'M1' };
    const issues: Record<string, QueueIssue> = {
      '1': openPr(1, 'NEEDS_CHANGES'),
      '2': ready({ pareto: p(10, 1) }),
      '3': ready({ pareto: p(5, 1), route: { needs_design: true } }),
      '4': ready(grouped),
      '5': ready(grouped),
    };
    const initiatives: Record<string, Initiative> = { a: { topic: 't', status: 'active', milestones: [{ id: 'M1', issues: [4, 5], status: 'pending' }] } };
    const input = makeInput(issues, {
      campaigns: [{ repo: 'r', issues, initiatives }],
      parallelMax: 2,
      resource: { verdict: 'defer', batch_size: 0, reasons: [] } as unknown as WaveInput['resource'],
    });
    const proposal: Proposal = {
      units: [unit(3, 'plan', generic), unit(4, 'implement', generic), unit(5, 'implement', generic), unit(99, 'plan', generic)],
      actions: [{ id: 'r#1', action: 'merge-gate' }],
      skips: [{ id: 'r#2', reason: 'bad-reason' }],
    };
    const size: SizeContext = { sizing: PR_SIZING_DEFAULTS };
    const result = checkProposal(input, proposal, size);
    const ctx = buildProposalCheckContext(input, proposal, result.expected, size);
    const combined = [
      ...checkR1Availability(ctx),
      ...checkR2DrainFirst(ctx),
      ...checkR3ParetoOrder(ctx),
      ...checkR4Slots(ctx),
      ...checkR5Chains(ctx),
      ...checkR6UnitSizing(ctx),
    ];
    expect(result.ok).toBe(false);
    expect(result.violations).toEqual(combined);
    expect(new Set(result.violations.map((v) => v.rule))).toEqual(new Set(['R1', 'R3', 'R4', 'R5', 'R6']));
  });
});
