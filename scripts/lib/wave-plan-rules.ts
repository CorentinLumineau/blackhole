import { isRecord } from './decision-journal/schema.ts';
import { checkBatch, type WaveInput, type WavePlan } from './pareto-order.ts';
import { sizingForIssue, type PrSizing } from './pr-sizing.ts';
import { checkUnitSize, type PlanMeasure, type SizedUnit } from './unit-size.ts';

/** The closed set of reasons a unit may be left out of the Pareto order (R3). */
export const SKIP_REASONS = ['clarify-pending', 'owner-instruction', 'peer-claim'] as const;

/** The batch an orchestrator proposes: units with their chain, merge-gate actions, and `skips` (the proposal's held rows). */
export type Proposal = {
  /** `members` is set by the receipt on a group unit (id = lead); a proposal need not carry it. */
  units: Array<{ id: string; step?: string; chain?: string[]; members?: number[] }>;
  actions?: Array<{ id: string; action: string }>;
  skips?: Array<{ id: string; reason: string }>;
};

/**
 * Whether `v` has the shape the rules can read; anything else is bad usage, not a refused proposal.
 * Only the `#<number>` tail of a unit id is fixed: a campaign's repo name can also be a nested group,
 * a bare directory name or `<repo>@<dir>`.
 */
export const isProposal = (v: unknown): v is Proposal => {
  if (!isRecord(v)) return false;
  const isRows = (rows: unknown): rows is Array<Record<string, unknown>> => Array.isArray(rows) && rows.every(isRecord);
  const isUnit = (u: Record<string, unknown>) => typeof u.id === 'string' && /^.+#\d+$/.test(u.id) && (u.chain == null || Array.isArray(u.chain));
  return isRows(v.units) && v.units.every(isUnit) && [v.actions, v.skips].every((rows) => rows == null || isRows(rows));
};

/** One broken rule of `checkProposal`, naming the unit ids it concerns. */
export type Violation = { rule: 'R1' | 'R2' | 'R3' | 'R4' | 'R5' | 'R6'; ids: string[]; message: string };

/** What R6 judges against: the budgets, and the measured plan figures of each unit id (absent while the unit has no plan). */
export type SizeContext = { sizing: PrSizing; plans?: Record<string, PlanMeasure> };

/** Shared indexed view of a proposal and its expected wave plan, passed to each R1-R6 validator. */
export type ProposalCheckContext = {
  input: WaveInput;
  proposal: Proposal;
  size?: SizeContext;
  expected: WavePlan;
  byId: Map<string, WavePlan['units'][number]>;
  heldBy: Map<string, string>;
  leadOf: Map<string, string>;
  deferred: Map<string, string>;
  ids: string[];
  skips: Array<{ id: string; reason: string }>;
};

const list = (ids: string[]): string => ids.join(', ');

// Fill order: the planned units, then the ones that found no slot. What ranks above a proposed unit and is not proposed itself.
export const passedOver = (plan: WavePlan, ids: string[]): string[] => {
  const order = [...plan.units.map((u) => u.id), ...plan.held.filter((h) => h.reason === 'no-slot').map((h) => h.id)];
  return order.slice(0, Math.max(-1, ...order.map((id, i) => (ids.includes(id) ? i : -1))) + 1).filter((id) => !ids.includes(id));
};

/** Indexes `expected` and `proposal` once so R1-R6 validators stay pure and avoid repeated scans. */
export function buildProposalCheckContext(
  input: WaveInput,
  proposal: Proposal,
  expected: WavePlan,
  size?: SizeContext,
): ProposalCheckContext {
  const skips = proposal.skips ?? [];
  const ids = proposal.units.map((u) => u.id);
  const byId = new Map(expected.units.map((u) => [u.id, u]));
  const heldBy = new Map(expected.held.map((h) => [h.id, h.reason]));
  const leadOf = new Map(expected.held.filter((h) => h.reason === 'grouped').map((h) => [h.id, h.detail?.[0] ?? '']));
  const deferred = new Map(expected.deferred.map((d) => [d.id, d.reason]));
  return { input, proposal, size, expected, byId, heldBy, leadOf, deferred, ids, skips };
}

const formatUnavailableReason = (reason: string | undefined, lead: string | undefined): string => {
  if (!reason) return 'not a unit of the plan';
  return `held (${reason}${lead ? `: ${lead}` : ''})`;
};

function unavailableUnitViolation(ctx: ProposalCheckContext, id: string): Violation | null {
  const reason = ctx.heldBy.get(id);
  if (ctx.byId.has(id) || ctx.deferred.has(id) || reason === 'no-slot') return null;
  const lead = ctx.leadOf.get(id);
  if (ctx.size && lead && ctx.ids.includes(lead)) return null; // reported once by R6
  return { rule: 'R1', ids: [id], message: `${id} cannot run now: ${formatUnavailableReason(reason, lead)}` };
}

/** R1: every proposed unit and action is one the plan can run now (known, not duplicated, not held). */
export function checkR1Availability(ctx: ProposalCheckContext): Violation[] {
  const violations: Violation[] = [];
  const dupes = ctx.ids.filter((id, i) => ctx.ids.indexOf(id) !== i);
  if (dupes.length) violations.push({ rule: 'R1', ids: dupes, message: `unit proposed twice: ${list(dupes)}` });
  for (const id of new Set(ctx.ids)) {
    const v = unavailableUnitViolation(ctx, id);
    if (v) violations.push(v);
  }
  for (const a of ctx.proposal.actions ?? []) {
    const planned = ctx.expected.actions.some((x) => x.id === a.id && x.action === a.action);
    if (!planned) violations.push({ rule: 'R1', ids: [a.id], message: `${a.id} has no ${a.action} action in the plan` });
  }
  return violations;
}

/** R2: no new unit while a spawnable drain item is left out (`checkBatch`, per repo). */
export function checkR2DrainFirst(ctx: ProposalCheckContext): Violation[] {
  const violations: Violation[] = [];
  const declared = new Set(ctx.skips.map((s) => s.id));
  for (const c of ctx.input.campaigns) {
    const mine = ctx.ids.filter((id) => id.startsWith(`${c.repo}#`));
    const batch = mine.map((id) => Number(id.slice(c.repo.length + 1)));
    const { offenders, skipped } = checkBatch(c.issues, batch, ctx.expected.lightOnly);
    // A drain item `planWave` defers for test slots (R4) or holds for a peer cannot run in this wave, so leaving it out is not a drain-first breach.
    const left = skipped
      .map((n) => `${c.repo}#${n}`)
      .filter((id) => !declared.has(id) && !ctx.deferred.has(id) && ctx.heldBy.get(id) !== 'peer-claim');
    if (offenders.length && left.length) {
      violations.push({
        rule: 'R2',
        ids: left,
        message: `drain first: ${list(left)} need a worker and are left out while ${list(offenders.map((n) => `${c.repo}#${n}`))} start`,
      });
    }
  }
  return violations;
}

/** Why R3 refuses a declared skip: a reason outside the closed set, or an `owner-instruction` no recorded instruction backs. */
function skipRefusal(input: WaveInput, s: { id: string; reason: string }): string | null {
  if (!(SKIP_REASONS as readonly string[]).includes(s.reason)) return `skip reason "${s.reason}" for ${s.id} is not one of ${SKIP_REASONS.join(', ')}`;
  if (s.reason !== 'owner-instruction' || input.ownerInstructions?.get(s.id)) return null;
  return (
    `owner-instruction for ${s.id}: owner-decisions.json records no instruction of the owner as the last ruling whose \`refs\` name it or its PR. ` +
    'An issue with no unattended work left is not a skip: give it a label of decisions.owner_gate.hold_labels while it has no PR, or park it as an owner-gated question'
  );
}

/** The declared skips R3 accepts. A refused one takes nothing out of the expected plan. */
export const acceptedSkips = (input: WaveInput, proposal: Proposal): Array<{ id: string; reason: string }> =>
  (proposal.skips ?? []).filter((s) => skipRefusal(input, s) === null);

/** R3: units are a Pareto prefix of the plan, short only for declared skips with a closed reason, `owner-instruction` only when it is recorded. */
export function checkR3ParetoOrder(ctx: ProposalCheckContext): Violation[] {
  const violations: Violation[] = ctx.skips.flatMap((s) => {
    const message = skipRefusal(ctx.input, s);
    return message ? [{ rule: 'R3' as const, ids: [s.id], message }] : [];
  });
  const passed = passedOver(ctx.expected, ctx.ids).filter((id) => !ctx.skips.some((s) => s.id === id));
  if (passed.length) {
    violations.push({
      rule: 'R3',
      ids: passed,
      message: `Pareto order: ${list(passed)} rank above a proposed unit and are neither proposed nor skipped with a reason`,
    });
  }
  return violations;
}

/** R4: at most `slots` units, and no heavy step the resource gate defers or test slots lack. */
export function checkR4Slots(ctx: ProposalCheckContext): Violation[] {
  const violations: Violation[] = [];
  if (ctx.ids.length > ctx.expected.slots) {
    violations.push({ rule: 'R4', ids: ctx.ids, message: `${ctx.ids.length} units for ${ctx.expected.slots} slot(s)` });
  }
  const heavy = ctx.ids.filter((id) => ctx.deferred.has(id));
  if (heavy.length) {
    violations.push({
      rule: 'R4',
      ids: heavy,
      message: `heavy step deferred: ${heavy.map((id) => `${id} (${ctx.deferred.get(id)})`).join(', ')}`,
    });
  }
  return violations;
}

/** R5: each unit's chain and next step match what `ROUTE_CHAINS` gives its route. */
export function checkR5Chains(ctx: ProposalCheckContext): Violation[] {
  const violations: Violation[] = [];
  for (const u of ctx.proposal.units) {
    const want = ctx.byId.get(u.id);
    if (!want) continue;
    if (!u.chain || u.chain.join() !== want.chain.join()) {
      violations.push({
        rule: 'R5',
        ids: [u.id],
        message: `${u.id} chain is ${u.chain ? u.chain.join(', ') : 'missing'}; its route gives ${want.chain.join(', ')}`,
      });
    } else if (u.step !== undefined && u.step !== want.step) {
      violations.push({ rule: 'R5', ids: [u.id], message: `${u.id} step is ${u.step}; the next step is ${want.step}` });
    }
  }
  return violations;
}

function buildSizedUnit(
  ctx: ProposalCheckContext,
  u: Proposal['units'][number],
  size: SizeContext,
): { unit: SizedUnit; sizing: PrSizing } {
  const sep = u.id.lastIndexOf('#');
  const repo = u.id.slice(0, sep);
  const issues = ctx.input.campaigns.find((c) => c.repo === repo)?.issues ?? {};
  const leadNum = Number(u.id.slice(sep + 1));
  const planned = ctx.byId.get(u.id);
  const numbers = planned?.members ?? [leadNum];
  const members = numbers.map((n) => ({ issue: n, size: issues[String(n)]?.size, ac_count: issues[String(n)]?.ac_count }));
  const unit: SizedUnit = { key: u.id, step: u.step ?? planned?.step ?? '', members, plan: size.plans?.[u.id] };
  return { unit, sizing: sizingForIssue(size.sizing, issues[String(leadNum)], members.length) };
}

/** R6: an oversized unit is refused at implement, and a split of grouped members is refused; runs only when `size` is passed. */
export function checkR6UnitSizing(ctx: ProposalCheckContext): Violation[] {
  if (!ctx.size) return [];
  const violations: Violation[] = [];
  for (const id of ctx.ids) {
    const lead = ctx.leadOf.get(id);
    if (lead && ctx.ids.includes(lead)) {
      violations.push({ rule: 'R6', ids: [lead, id], message: `${lead} and ${id} should be one unit: propose ${lead} with its members` });
    }
  }
  for (const u of ctx.proposal.units) {
    const { unit, sizing } = buildSizedUnit(ctx, u, ctx.size);
    for (const r of checkUnitSize(unit, sizing)) violations.push({ rule: 'R6', ids: [r.unit], message: r.detail });
  }
  return violations;
}
