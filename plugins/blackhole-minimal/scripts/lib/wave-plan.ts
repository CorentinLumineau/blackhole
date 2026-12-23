import { createHash } from 'crypto';
import { checkBatch, planWave, type WaveInput, type WavePlan } from './pareto-order.ts';
import { sizingForIssue, type PrSizing } from './pr-sizing.ts';
import { checkUnitSize, type PlanMeasure, type SizedUnit } from './unit-size.ts';

// The spawn gate (`wave-plan.ts check`, V-WAVE-01): a proposed batch is judged against the wave
// `planWave` computes from the same inputs, and an accepted one yields the receipt.
//   R1 every proposed unit and action is one the plan can run now (known, not held)
//   R2 no unit while a spawnable drain item is left out (`checkBatch`, per repo)
//   R3 the units are a Pareto prefix of the plan, short only for a declared skip with a closed reason (`planFor` picks the plan)
//   R4 at most `slots` units, and no heavy step the resource gate defers or the test slots lack
//   R5 each unit's chain is the one `ROUTE_CHAINS` gives its route
//   R6 an oversized unit (judged by its lead issue's initiative budget, else the global one) is refused at the implement step, allowed at router or plan (`checkUnitSize`), and in effective milestone mode a split of what `proposeGroups` merges is refused; runs only when the caller passes `size`

/** The closed set of reasons a unit may be left out of the Pareto order (R3). */
export const SKIP_REASONS = ['clarify-pending', 'owner-instruction', 'peer-claim'] as const;

/** The batch an orchestrator proposes: units with their chain, merge-gate actions, and `skips` (the proposal's held rows). */
export type Proposal = {
  /** `members` is set by the receipt on a group unit (id = lead); a proposal need not carry it. */
  units: Array<{ id: string; step?: string; chain?: string[]; members?: number[] }>;
  actions?: Array<{ id: string; action: string }>;
  skips?: Array<{ id: string; reason: string }>;
};
/** One broken rule of `checkProposal`, naming the unit ids it concerns. */
export type Violation = { rule: 'R1' | 'R2' | 'R3' | 'R4' | 'R5' | 'R6'; ids: string[]; message: string };
/** The verdict of `checkProposal`: `expected` is the plan the same inputs give. */
export type Check = { ok: boolean; violations: Violation[]; expected: WavePlan };

const list = (ids: string[]): string => ids.join(', ');

/** What R6 judges against: the budgets, and the measured plan figures of each unit id (absent while the unit has no plan). */
export type SizeContext = { sizing: PrSizing; plans?: Record<string, PlanMeasure> };

// Fill order: the planned units, then the ones that found no slot. What ranks above a proposed unit and is not proposed itself.
const passedOver = (plan: WavePlan, ids: string[]): string[] => {
  const order = [...plan.units.map((u) => u.id), ...plan.held.filter((h) => h.reason === 'no-slot').map((h) => h.id)];
  return order.slice(0, Math.max(-1, ...order.map((id, i) => (ids.includes(id) ? i : -1))) + 1).filter((id) => !ids.includes(id));
};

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
  const skips = proposal.skips ?? [];
  const ids = proposal.units.map((u) => u.id);
  const expected = planFor({ ...input, sizing: input.sizing ?? size?.sizing }, ids, skips.map((s) => s.id));
  const violations: Violation[] = [];
  const add = (rule: Violation['rule'], ids: string[], message: string) => violations.push({ rule, ids, message });
  const byId = new Map(expected.units.map((u) => [u.id, u]));
  const heldBy = new Map(expected.held.map((h) => [h.id, h.reason]));
  const leadOf = new Map(expected.held.filter((h) => h.reason === 'grouped').map((h) => [h.id, h.detail?.[0] ?? '']));
  const deferred = new Map(expected.deferred.map((d) => [d.id, d.reason]));

  const dupes = ids.filter((id, i) => ids.indexOf(id) !== i);
  if (dupes.length) add('R1', dupes, `unit proposed twice: ${list(dupes)}`);
  for (const id of new Set(ids)) {
    const reason = heldBy.get(id);
    if (byId.has(id) || deferred.has(id) || reason === 'no-slot') continue;
    if (reason === 'grouped' && ids.includes(leadOf.get(id) ?? '')) continue; // reported once by R6
    add('R1', [id], `${id} cannot run now: ${reason ? `held (${reason})` : 'not a unit of the plan'}`);
  }
  for (const a of proposal.actions ?? []) {
    if (!expected.actions.some((x) => x.id === a.id && x.action === a.action)) add('R1', [a.id], `${a.id} has no ${a.action} action in the plan`);
  }

  // R2: the drain-first rule is `checkBatch`'s, applied to each repo's own queue.
  for (const c of input.campaigns) {
    const mine = ids.filter((id) => id.startsWith(`${c.repo}#`));
    const batch = mine.map((id) => Number(id.slice(c.repo.length + 1)));
    const declared = new Set(skips.map((s) => s.id));
    const { offenders, skipped } = checkBatch(c.issues, batch, expected.lightOnly);
    // A drain item `planWave` defers for test slots (R4) or holds for a peer cannot run in this wave, so leaving it out is not a drain-first breach.
    const left = skipped.map((n) => `${c.repo}#${n}`).filter((id) => !declared.has(id) && !deferred.has(id) && heldBy.get(id) !== 'peer-claim');
    if (offenders.length && left.length) add('R2', left, `drain first: ${list(left)} need a worker and are left out while ${list(offenders.map((n) => `${c.repo}#${n}`))} start`);
  }

  for (const s of skips) {
    if (!(SKIP_REASONS as readonly string[]).includes(s.reason)) add('R3', [s.id], `skip reason "${s.reason}" for ${s.id} is not one of ${SKIP_REASONS.join(', ')}`);
  }
  const passed = passedOver(expected, ids).filter((id) => !skips.some((s) => s.id === id));
  if (passed.length) add('R3', passed, `Pareto order: ${list(passed)} rank above a proposed unit and are neither proposed nor skipped with a reason`);

  if (ids.length > expected.slots) add('R4', ids, `${ids.length} units for ${expected.slots} slot(s)`);
  const heavy = ids.filter((id) => deferred.has(id));
  if (heavy.length) add('R4', heavy, `heavy step deferred: ${heavy.map((id) => `${id} (${deferred.get(id)})`).join(', ')}`);

  for (const u of proposal.units) {
    const want = byId.get(u.id);
    if (!want) continue;
    if (!u.chain || u.chain.join() !== want.chain.join()) add('R5', [u.id], `${u.id} chain is ${u.chain ? u.chain.join(', ') : 'missing'}; its route gives ${want.chain.join(', ')}`);
    else if (u.step !== undefined && u.step !== want.step) add('R5', [u.id], `${u.id} step is ${u.step}; the next step is ${want.step}`);
  }

  if (size) {
    for (const id of ids) {
      const lead = leadOf.get(id);
      if (lead && ids.includes(lead)) add('R6', [lead, id], `${lead} and ${id} should be one unit: propose ${lead} with its members`);
    }
    const sized = proposal.units.map((u) => {
      const sep = u.id.lastIndexOf('#');
      const repo = u.id.slice(0, sep);
      const issues = input.campaigns.find((c) => c.repo === repo)?.issues ?? {};
      const numbers = byId.get(u.id)?.members ?? [Number(u.id.slice(sep + 1))];
      const members = numbers.map((n) => ({ issue: n, size: issues[String(n)]?.size, ac_count: issues[String(n)]?.ac_count }));
      const unit: SizedUnit = { key: u.id, step: u.step ?? byId.get(u.id)?.step ?? '', members, plan: size.plans?.[u.id] };
      return { unit, sizing: sizingForIssue(size.sizing, issues[String(Number(u.id.slice(sep + 1)))]) };
    });
    for (const { unit, sizing } of sized) {
      for (const r of checkUnitSize(unit, sizing)) add('R6', [r.unit], r.detail);
    }
  }
  return { ok: violations.length === 0, violations, expected };
}

/** The receipt of an accepted proposal (plan § Database/API Schema Changes): `units`, `actions` and `held` are exactly the approved proposal, `slots` is the plan's slot arithmetic. */
export type Receipt = {
  receipt_id: string;
  inputs_digest: string;
  units: Proposal['units'];
  actions: Array<{ id: string; action: string }>;
  held: Array<{ id: string; reason: string }>;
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
  const held = (proposal.skips ?? []).map(({ id, reason }) => ({ id, reason }));
  const { parallelMax, pace, usage, resource, ghBudget } = input;
  // The turn a repo had last is history, not state: the same wave checked twice keeps its id.
  const campaigns = input.campaigns.map(({ lastServed: _lastServed, ...c }) => c);
  // Added only when given, so a receipt id for a run without the flag is unchanged.
  const inputs_digest = sha256(JSON.stringify(canonical({ campaigns, parallelMax, pace, usage, resource, ...(ghBudget ? { ghBudget } : {}) })));
  const slots = { slots: expected.slots, test_slots: expected.testSlots, light_only: expected.lightOnly };
  return { receipt_id: receiptId({ inputs_digest, units, actions, held }), inputs_digest, units, actions, held, slots, at };
}

/** The one definition of `receipt_id`: a hash of the inputs digest and the approved set, each unit with its step, chain and group members (`record-group` writes the members into queue.json). The writer and every verifier call it, so they cannot drift. */
export function receiptId({ inputs_digest, units, actions, held }: Pick<Receipt, 'inputs_digest' | 'units' | 'actions' | 'held'>): string {
  const approved = { units: units.map((u) => `${u.id}:${u.step ?? ''}:${(u.chain ?? []).join('>')}:${(u.members ?? []).join(',')}`).sort(), actions: actions.map((a) => `${a.id}:${a.action}`).sort(), held: held.map((h) => `${h.id}:${h.reason}`).sort() };
  return sha256(`${inputs_digest}\n${JSON.stringify(approved)}`);
}
