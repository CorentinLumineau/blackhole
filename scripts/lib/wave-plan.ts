import { createHash } from 'crypto';
import { checkBatch, planWave, type WaveHold, type WaveInput, type WavePlan, type WaveUnit } from './pareto-order.ts';

// The spawn gate (`wave-plan.ts check`, V-WAVE-01): a proposed batch is judged against the wave
// `planWave` computes from the same inputs, and an accepted one yields the receipt.
//   R1 every proposed unit and action is one the plan can run now (known, not held)
//   R2 no unit while a spawnable drain item is left out (`checkBatch`, per repo)
//   R3 the units are a Pareto prefix of the plan, short only for a declared skip with a closed reason
//   R4 at most `slots` units, and no heavy step the resource gate defers or the test slots lack
//   R5 each unit's chain is the one `ROUTE_CHAINS` gives its route

export const SKIP_REASONS = ['clarify-pending', 'owner-instruction', 'peer-claim'] as const;

export type Proposal = {
  units: Array<{ id: string; step?: string; chain?: string[] }>;
  actions?: Array<{ id: string; action: string }>;
  skips?: Array<{ id: string; reason: string }>;
};
export type Violation = { rule: 'R1' | 'R2' | 'R3' | 'R4' | 'R5'; ids: string[]; message: string };
export type Check = { ok: boolean; violations: Violation[]; expected: WavePlan };

const list = (ids: string[]): string => ids.join(', ');

export function checkProposal(input: WaveInput, proposal: Proposal): Check {
  const skips = proposal.skips ?? [];
  const expected = planWave({ ...input, skip: skips.map((s) => s.id) });
  const violations: Violation[] = [];
  const add = (rule: Violation['rule'], ids: string[], message: string) => violations.push({ rule, ids, message });
  const byId = new Map(expected.units.map((u) => [u.id, u]));
  const heldBy = new Map(expected.held.map((h) => [h.id, h.reason]));
  const deferred = new Map(expected.deferred.map((d) => [d.id, d.reason]));
  const ids = proposal.units.map((u) => u.id);

  const dupes = ids.filter((id, i) => ids.indexOf(id) !== i);
  if (dupes.length) add('R1', dupes, `unit proposed twice: ${list(dupes)}`);
  for (const id of new Set(ids)) {
    const reason = heldBy.get(id);
    if (byId.has(id) || deferred.has(id) || reason === 'no-slot') continue;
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
    const left = skipped.map((n) => `${c.repo}#${n}`).filter((id) => !declared.has(id));
    if (offenders.length && left.length) add('R2', left, `drain first: ${list(left)} need a worker and are left out while ${list(offenders.map((n) => `${c.repo}#${n}`))} start`);
  }

  for (const s of skips) {
    if (!(SKIP_REASONS as readonly string[]).includes(s.reason)) add('R3', [s.id], `skip reason "${s.reason}" for ${s.id} is not one of ${SKIP_REASONS.join(', ')}`);
  }
  // Fill order: the planned units, then the ones that found no slot.
  const order = [...expected.units.map((u) => u.id), ...expected.held.filter((h) => h.reason === 'no-slot').map((h) => h.id)];
  const last = Math.max(-1, ...order.map((id, i) => (ids.includes(id) ? i : -1)));
  const passed = order.slice(0, last + 1).filter((id) => !ids.includes(id));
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
  return { ok: violations.length === 0, violations, expected };
}

export type Receipt = {
  receipt_id: string;
  inputs_digest: string;
  units: WaveUnit[];
  actions: Array<{ id: string; action: string }>;
  held: WaveHold[];
  slots: number;
  at: string;
};

const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');

/** The receipt of an accepted proposal: only the approved units and actions, `receipt_id` over the inputs digest and that set. */
export function buildReceipt(input: WaveInput, proposal: Proposal, expected: WavePlan, at: string): Receipt {
  const ids = new Set(proposal.units.map((u) => u.id));
  const units = expected.units.filter((u) => ids.has(u.id));
  const actions = (proposal.actions ?? []).map(({ id, action }) => ({ id, action }));
  const { campaigns, parallelMax, pace, usage, resource } = input;
  const inputs_digest = sha256(JSON.stringify({ campaigns, parallelMax, pace, usage, resource }));
  const approved = { units: units.map((u) => u.id).sort(), actions: actions.map((a) => `${a.id}:${a.action}`).sort() };
  return { receipt_id: sha256(`${inputs_digest}\n${JSON.stringify(approved)}`), inputs_digest, units, actions, held: expected.held, slots: expected.slots, at };
}
