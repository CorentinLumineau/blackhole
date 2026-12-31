import { createHash } from 'crypto';
import { planWave, type WaveInput, type WavePlan } from './pareto-order.ts';
import {
  acceptedSkips,
  buildProposalCheckContext,
  checkR1Availability,
  checkR2DrainFirst,
  checkR3ParetoOrder,
  checkR4Slots,
  checkR5Chains,
  checkR6UnitSizing,
  isProposal,
  passedOver,
  SKIP_REASONS,
  type Proposal,
  type ProposalCheckContext,
  type SizeContext,
  type Violation,
} from './wave-plan-rules.ts';
import { receiptId } from './wave-receipt.ts';

export { isProposal, receiptId, SKIP_REASONS, type Proposal, type ProposalCheckContext, type SizeContext, type Violation };

// The spawn gate (`wave-plan.ts check`, V-WAVE-01): a proposed batch is judged against the wave
// `planWave` computes from the same inputs, and an accepted one yields the receipt.
//   R1 every proposed unit and action is one the plan can run now (known, not held)
//   R2 no unit while a spawnable drain item is left out (`checkBatch`, per repo)
//   R3 the units are a Pareto prefix of the plan, short only for a declared skip with a closed reason, `owner-instruction` only when `ownerInstructions` holds it (`planFor` picks the plan)
//   R4 at most `slots` units, and no heavy step the resource gate defers or the test slots lack
//   R5 each unit's chain is the one `ROUTE_CHAINS` gives its route
//   R6 an oversized unit of two or more issues (judged by its lead issue's initiative budget, else the global one) is refused at the implement step, allowed at router or plan (`checkUnitSize`), and in effective milestone mode a split of what `proposeGroups` merges is refused; runs only when the caller passes `size`

/** The verdict of `checkProposal`: `expected` is the plan the same inputs give. */
export type Check = { ok: boolean; violations: Violation[]; expected: WavePlan };

/**
 * The plan a proposal is judged against. One that is the printed plan less its declared skips is judged against that plan:
 * whatever would take the place of a skipped unit was never offered, so leaving it out breaks no order. Any other proposal
 * is judged against the plan filled again without the skipped units.
 */
function planFor(input: WaveInput, ids: string[], skips: string[]): WavePlan {
  const printed = planWave(input);
  if (!skips.length) return printed;
  const units = new Map(printed.units.map((u) => [u.id, u]));
  const offered = ids.every((id) => units.has(id) && !(units.get(id)!.members ?? []).concat(units.get(id)!.issue).some((n) => skips.includes(`${units.get(id)!.repo}#${n}`)));
  return offered && passedOver(printed, ids).every((id) => skips.includes(id)) ? printed : planWave({ ...input, skip: skips });
}

/** Judges a proposed batch against `planWave` (R1-R6); `ok` is false when any rule is violated. */
export function checkProposal(input: WaveInput, proposal: Proposal, size?: SizeContext): Check {
  const skips = acceptedSkips(input, proposal);
  const ids = proposal.units.map((u) => u.id);
  const expected = planFor({ ...input, sizing: input.sizing ?? size?.sizing }, ids, skips.map((s) => s.id));
  const ctx = buildProposalCheckContext(input, proposal, expected, size);
  const violations: Violation[] = [
    ...checkR1Availability(ctx),
    ...checkR2DrainFirst(ctx),
    ...checkR3ParetoOrder(ctx),
    ...checkR4Slots(ctx),
    ...checkR5Chains(ctx),
    ...checkR6UnitSizing(ctx),
  ];
  return { ok: violations.length === 0, violations, expected };
}

/** `expected` as a refusal prints it: with the skips R3 accepts and without their units and merges, so that proposing it again touches no skipped issue. */
export function expectedProposal(input: WaveInput, proposal: Proposal, expected: WavePlan): WavePlan & Pick<Proposal, 'skips'> {
  const skips = acceptedSkips(input, proposal);
  if (!skips.length) return expected;
  const isLeft = ({ id }: { id: string }): boolean => !skips.some((s) => s.id === id);
  return { ...expected, actions: expected.actions.filter(isLeft), units: expected.units.filter(isLeft), skips };
}

/** The receipt of an accepted proposal (plan § Database/API Schema Changes): `units`, `actions` and `held` are exactly the approved proposal, `slots` is the plan's slot arithmetic. The `ref` of an `owner-instruction` row quotes the recorded instruction, never the proposal. */
export type Receipt = {
  receipt_id: string;
  inputs_digest: string;
  units: Proposal['units'];
  actions: Array<{ id: string; action: string }>;
  held: Array<{ id: string; reason: string; ref?: string }>;
  slots: { slots: number; test_slots: number; light_only: boolean };
  at: string;
};

const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');

// Object keys sorted recursively, so two equal inputs digest alike whatever their key order.
const canonical = (v: unknown): unknown => {
  if (Array.isArray(v)) return v.map(canonical);
  if (typeof v === 'object' && v !== null) {
    return Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, x]) => [k, canonical(x)]));
  }
  return v;
};

/** The receipt of an accepted proposal: `receipt_id` is a hash of the canonical inputs digest and the approved set. */
export function buildReceipt(input: WaveInput, proposal: Proposal, expected: WavePlan, at: string): Receipt {
  const units = proposal.units.map(({ id, step, chain }) => {
    const members = expected.units.find((u) => u.id === id)?.members;
    return { id, ...(step !== undefined ? { step } : {}), ...(chain !== undefined ? { chain } : {}), ...(members ? { members } : {}) };
  });
  const actions = (proposal.actions ?? []).map(({ id, action }) => ({ id, action }));
  const held = (proposal.skips ?? []).map(({ id, reason }) => {
    const ref = reason === 'owner-instruction' ? input.ownerInstructions?.get(id) : undefined;
    return { id, reason, ...(ref ? { ref } : {}) };
  });
  const { parallelMax, pace, usage, resource, ghBudget } = input;
  // The turn a repo had last is history, not state: the same wave checked twice keeps its id.
  const campaigns = input.campaigns.map(({ lastServed: _lastServed, ...c }) => c);
  // Added only when given, so a receipt id for a run without the flag is unchanged.
  const inputs_digest = sha256(JSON.stringify(canonical({ campaigns, parallelMax, pace, usage, resource, ...(ghBudget ? { ghBudget } : {}) })));
  const slots = { slots: expected.slots, test_slots: expected.testSlots, light_only: expected.lightOnly };
  return { receipt_id: receiptId({ inputs_digest, units, actions, held }), inputs_digest, units, actions, held, slots, at };
}
