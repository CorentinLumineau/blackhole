import { readBoundary } from './profile.ts';
import { capWorkersByCi, type CiCapacity } from './ci-capacity.ts';
import { DONE_STATUSES } from './campaign-status/queue.ts';
import type { QueueIssue } from './campaign-status/types.ts';
import { sessionRequestsAffinityGroups } from './orchestrator-session.ts';
import { hasKnownPaths, liveWorkers, planWave, type WaveInput, type WavePlan, type WaveUnit } from './pareto-order.ts';
import { DEFAULT_MB_PER_WORKER, decideScale, MEM_RESERVE_MB, type ScaleInput, type ScaleTerm } from './scale.ts';
import { workersAllowed, type UsageBudgetConfig, type WeeklyReading } from './usage-budget.ts';
import { readingsFor } from './usage-history.ts';
import { writesCode } from './wave-shape.ts';

// The resource-to-backlog optimizer (`optimizer.md`). It plans nothing itself: `tightenWave` narrows the input of
// `planWave`, which keeps every gate and hold, and `explainWave` says why the plan came out as it did. So the room for
// workers never grows; only smaller lots, under `batch` with an idle CI, can fill it with more units.
// Pure: the caller reads the files and the clock.

const ROOT = 'optimizer';
type Campaigns = WaveInput['campaigns'];
type Ceiling = NonNullable<ScaleInput['ceiling']>;

/** `optimizer.enabled`, false when absent. A wrong type or an unknown key throws with the full key path. */
export function readOptimizer(config: Record<string, unknown>): boolean {
  const raw = config[ROOT];
  if (raw === undefined) return false;
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error(`${ROOT}: expected an object, got ${JSON.stringify(raw)}`);
  const extra = Object.keys(raw).find((key) => key !== 'enabled');
  if (extra !== undefined) throw new Error(`${ROOT}.${extra}: unknown key`);
  const { enabled } = raw as { enabled?: unknown };
  if (enabled !== undefined && typeof enabled !== 'boolean') throw new Error(`${ROOT}.enabled: expected a boolean, got ${JSON.stringify(enabled)}`);
  return enabled === true;
}

/** Whether an issue's own pull request waits for a CI answer. A watch read on another pull request says nothing, and a `stuck` head is the owner's, not a queue. */
export const waitsForCi = (i: QueueIssue): boolean => !DONE_STATUSES.includes(i.status ?? '') && i.ci_watch?.state === 'awaiting-ci' && i.ci_watch.pr === i.pr && !i.ci_watch.stuck;

/** How much CI already has to do; `depth` is null when nothing says. */
export type CiDepth = { depth: number | null; reading: string };

/**
 * The deeper of two queues: jobs no idle runner can take (`usage-budget.ts --ci-capacity`), and own pull requests
 * whose CI has not answered (`waitsForCi`, kept only under `pipeline.ci_mode: async`).
 */
export function ciDepth(campaigns: Campaigns, ci: CiCapacity | null | undefined, asyncCi: boolean): CiDepth {
  const waiting = new Set(campaigns.flatMap((c) => Object.values(c.issues).filter(waitsForCi).map((i) => `${c.repo}#${i.pr}`)));
  const parts = [
    ...(ci ? [{ depth: Math.max(0, ci.queued_jobs - ci.idle_runners), reading: `${ci.queued_jobs} CI jobs queued, ${ci.idle_runners} runners idle` }] : []),
    ...(asyncCi ? [{ depth: waiting.size, reading: `${waiting.size} own pull requests wait for CI` }] : []),
  ];
  if (!parts.length) return { depth: null, reading: 'CI queue not read' };
  return { depth: Math.max(...parts.map((p) => p.depth)), reading: parts.map((p) => p.reading).join(', ') };
}

/** Issues in one lot: the minimum while CI is idle, one more per waiting job or pull request, never past the maximum. An unread queue gives the maximum, as without the optimizer. */
export const lotSize = (min: number, max: number, depth: number | null): number => (depth === null ? max : Math.min(max, min + depth));

const HOST_TERMS: readonly ScaleTerm[] = ['memory', 'load', 'pressure'];
/** From here swap counts as full. */
export const SWAP_FULL_PCT = 90;
/** Swap that is full matters only below this much available memory: pages nobody needs may stay there for days. */
export const SWAP_TIGHT_MEM_MB = 2 * MEM_RESERVE_MB;

/** What the host leaves room for, live workers included and never below one. A `scaling` block already counts memory and load itself. */
function hostCeilings(input: WaveInput): Ceiling[] {
  const host = input.resource?.host;
  if (!host) return [];
  const live = liveWorkers(input.campaigns);
  const out: Ceiling[] = [];
  if (!input.scaling) {
    const scaling = { floor: 1, cap: Math.max(1, input.parallelMax), mb_per_worker: DEFAULT_MB_PER_WORKER };
    const terms = decideScale({ live, ready: input.parallelMax, parallel_max: input.parallelMax, scaling, host }).terms;
    out.push(...terms.filter((t) => HOST_TERMS.includes(t.term)).map((t) => ({ workers: Math.max(1, t.limit), reason: t.reading })));
  }
  const swap = input.resource?.swap_used_pct;
  if (swap !== undefined && swap >= SWAP_FULL_PCT && host.mem_available_mb < SWAP_TIGHT_MEM_MB) {
    out.push({ workers: Math.max(1, live), reason: `swap ${swap}% full, ${host.mem_available_mb} MB available` });
  }
  return out;
}

const lowest = (ceilings: Ceiling[]): Ceiling | null => ceilings.reduce<Ceiling | null>((a, b) => (a && a.workers <= b.workers ? a : b), null);

/** What the optimizer decided before the wave was planned. */
export type Basis = { ci: CiDepth; lot: { max_issues: number; reason: string } };

/**
 * The same wave with less room: lots sized to the CI queue, the host's room as a ceiling, and `strictLots`. Only a repo
 * whose owner declared `batch` gets another lot size, inside the bounds declared there.
 */
export function tightenWave(input: WaveInput, asyncCi: boolean): { input: WaveInput; basis: Basis } {
  const ci = ciDepth(input.campaigns, input.usage?.ci, asyncCi);
  const { session } = input;
  const batch = session !== undefined && sessionRequestsAffinityGroups(session);
  const max_issues = batch ? lotSize(session.batch_min_issues, session.batch_max_issues, ci.depth) : 1;
  const reason = batch ? `${ci.reading}: ${session.batch_min_issues} to ${session.batch_max_issues} issues allowed` : `granularity ${session?.granularity ?? 'single'}: lots are not sized by the CI queue`;
  return {
    input: {
      ...input,
      strictLots: true,
      ceiling: lowest([...(input.ceiling ? [input.ceiling] : []), ...hostCeilings(input)]),
      ...(batch ? { session: { ...session, batch_max_issues: max_issues } } : {}),
    },
    basis: { ci, lot: { max_issues, reason } },
  };
}

/** The AI accounts every one of these campaigns allows; none when no boundary lists any. */
export function allowedAccounts(configs: ReadonlyArray<Record<string, unknown>>): string[] {
  const lists = configs.map((c) => readBoundary(c)?.ai_accounts).filter((l): l is string[] => Array.isArray(l));
  return lists.length ? lists[0].filter((a) => lists.every((l) => l.includes(a))) : [];
}

export type AccountShare = { account: string; weekly_pct: number | null; resets_at: string | null; workers: number; lots: string[]; reason: string };
export type OptimizerReport = {
  schema_version: 1;
  session: { account: string; host: string };
  /** What starts now, in order, and why. */
  lots: Array<{ id: string; members: number[]; step: string; why: string }>;
  parallelism: { running: number; starting: number; reason: string };
  lot_size: Basis['lot'];
  ci: CiDepth;
  /** How many units wait, per hold reason. */
  waiting: Record<string, number>;
  /** What the other allowed accounts have room for. A proposal: each account's own session plans and claims for itself. */
  other_accounts: AccountShare[];
  /** When the inputs of this plan change by themselves. Every turn plans again anyway. */
  recompute: { at: string; reason: string } | null;
};

export const OPTIMIZER_SCHEMA_VERSION = 1;
/** An account whose last reading is older has no known room: another session may have spent it since. */
export const ACCOUNT_READING_MAX_AGE_SECONDS = 3 * 3600;

const iso = (epochSeconds: number): string => new Date(epochSeconds * 1000).toISOString();
const membersOf = (u: WaveUnit): number[] => u.members ?? [u.issue];

function whyLot(u: WaveUnit, c: Campaigns[number]): string {
  const members = membersOf(u);
  const lead = c.issues[String(u.issue)];
  const why = [u.kind === 'drain'
    ? `an open pull request needs ${u.step}: finished before new work`
    : u.kind === 'continue'
      ? `already started, next step ${u.step}`
      : `priority ${lead?.pareto?.priority} (gain ${lead?.pareto?.gain}, effort ${lead?.pareto?.effort})`];
  if (u.kind !== 'drain' && members.some((n) => c.userQueueOrder?.includes(n))) why.push('put first by the owner');
  if (members.length > 1) why.push(`${members.length} related issues in one pull request`);
  if (u.kind !== 'drain' && writesCode(u.step)) {
    why.push(hasKnownPaths(c, members) ? 'shares no path with a running unit' : 'its paths are not known, so nothing else that writes code runs in this repository');
  }
  return why.join('; ');
}

export type ExplainInput = {
  /** The tightened input, the plan it gave and the units that start (all of them for `plan`, the approved ones for `check`). */
  input: WaveInput;
  basis: Basis;
  plan: WavePlan;
  units?: WaveUnit[];
  session: { account: string; host: string };
  /** The other accounts' source: the labels the boundary allows, every campaign's weekly readings, and the budget they are held to. */
  accounts: string[];
  history: WeeklyReading[];
  budget: UsageBudgetConfig;
  /** Set when `input`'s cap came from this account's own usage (catchup), which says nothing about another account: the workers the config gives one session. */
  configuredCap: number | null;
  /** Epoch seconds. */
  now: number;
};

/** Hands what this session leaves to accounts with room left, the one that loses its budget first in front. The units come from `planWave` with this session's units running, so they are disjoint from those and from each other. */
function shareLeftovers({ input, plan, units = plan.units, session, accounts, history, budget, configuredCap, now }: ExplainInput): AccountShare[] {
  const cap = configuredCap ?? input.scaling?.cap ?? input.parallelMax;
  const shares = accounts.filter((a) => a !== session.account).map((account): AccountShare & { reset: number } => {
    const last = history.filter((r) => r.account === account).sort((a, b) => a.observed_at - b.observed_at).at(-1);
    const none = { account, weekly_pct: null, resets_at: null, workers: 0, lots: [], reset: Number.POSITIVE_INFINITY };
    if (!last || now - last.observed_at > ACCOUNT_READING_MAX_AGE_SECONDS) return { ...none, reason: `no usage reading in the last ${ACCOUNT_READING_MAX_AGE_SECONDS / 3600} hours` };
    const known = { ...none, weekly_pct: last.used_percentage, resets_at: iso(last.resets_at), reset: last.resets_at };
    const verdict = workersAllowed({ seven_day: last }, now, budget, Math.max(1, cap));
    return { ...known, workers: verdict.verdict === 'GO' ? verdict.workers : 0, reason: `${verdict.reasons[0] ?? `weekly usage ${last.used_percentage}%`}; its 5-hour window is not known here` };
  }).sort((a, b) => a.reset - b.reset);
  const room = shares.reduce((n, s) => n + s.workers, 0);
  if (room) {
    // One worker per unit: its first issue carries the stamp and names the others, which are left out.
    const campaigns = input.campaigns.map((c) => {
      const issues = { ...c.issues };
      for (const u of units.filter((x) => x.repo === c.repo)) issues[String(u.issue)] = { ...issues[String(u.issue)], ...(u.members ? { group_members: u.members } : {}), dispatch: { receipt_id: 'planned', role: 'planned', step: u.step, at: iso(now) } };
      return { ...c, issues };
    });
    const live = liveWorkers(campaigns);
    const limits = plan.scale.terms.filter((t) => HOST_TERMS.includes(t.term)).map((t) => ({ workers: t.limit, reason: t.reading }));
    // From the configured cap, so the queue leaves the same total however many accounts share it.
    const ci = capWorkersByCi(Math.max(cap, live), input.usage?.ci ?? null);
    if (ci.applied) limits.push({ workers: ci.workers, reason: ci.reason ?? 'CI queue' });
    const heavy = units.filter((u) => u.weight === 'heavy').length;
    const rest = planWave({
      ...input,
      campaigns,
      skip: [...(input.skip ?? []), ...units.flatMap((u) => membersOf(u).filter((n) => n !== u.issue).map((n) => `${u.repo}#${n}`))],
      parallelMax: configuredCap === null ? Math.min(live + room, cap) : live + room,
      scaling: null,
      previousScale: null,
      ceiling: lowest([...(input.ceiling ? [input.ceiling] : []), ...limits]),
      pace: input.pace && { verdict: 'ok', reasons: [], wake_at: null },
      usage: { verdict: 'GO', workers: live + room, reasons: [], wake_at: null, hours_to_reset: null, weekly_fit: null },
      resource: input.resource && { ...input.resource, batch_size: Math.max(0, input.resource.batch_size - heavy) },
    }).units.map((u) => u.id);
    for (const s of shares) s.lots = rest.splice(0, s.workers);
  }
  return shares.map(({ reset: _reset, ...s }) => s);
}

/** The first moment an input of the plan changes by itself: a gate's wake time, or a budget window that resets. The usage verdict gives its window at least 15 minutes, so that one may name a moment up to 15 minutes late. */
function nextChange({ input, session, accounts, history, now }: ExplainInput): OptimizerReport['recompute'] {
  const { usage, pace, ghBudget } = input;
  const weekly = (account: string, own: boolean): number | undefined => {
    const rows = own ? readingsFor(history, account) : history.filter((r) => r.account === account);
    return rows.map((r) => r.resets_at).filter((at) => at > now).sort((a, b) => a - b)[0];
  };
  const moments: Array<{ at: number | null | undefined; reason: string }> = [
    { at: usage?.wake_at, reason: 'the usage gate opens again' },
    { at: pace?.wake_at, reason: 'the pace gate opens again' },
    { at: ghBudget && ghBudget.verdict !== 'ok' ? ghBudget.reset : null, reason: 'the forge API budget resets' },
    { at: typeof usage?.hours_to_reset === 'number' ? now + Math.ceil(usage.hours_to_reset * 3600) : null, reason: 'the usage window resets' },
    { at: weekly(session.account, true), reason: 'the weekly budget of this account resets' },
    ...accounts.filter((a) => a !== session.account).map((a) => ({ at: weekly(a, false), reason: `the weekly budget of ${a} resets` })),
  ];
  const next = moments.filter((m): m is { at: number; reason: string } => typeof m.at === 'number' && m.at > now).sort((a, b) => a.at - b.at)[0];
  return next ? { at: iso(next.at), reason: next.reason } : null;
}

/** Why the plan starts these lots, this many at once and at this size, what the other accounts could take, and when to plan again. */
export function explainWave(args: ExplainInput): OptimizerReport {
  const { input, basis, plan, units = plan.units, session } = args;
  const campaign = new Map(input.campaigns.map((c) => [c.repo, c]));
  const issues = new Map<string, QueueIssue>(input.campaigns.flatMap((c) => Object.entries(c.issues).map(([n, i]) => [`${c.repo}#${n}`, i] as const)));
  /** Whether a `grouped` issue is part of a unit that starts, runs or has its pull request, so it waits for nothing of its own. */
  const isPartOf = (id: string, lead: string): boolean => {
    const [own, other] = [issues.get(id), issues.get(lead)];
    return plan.units.some((u) => u.id === lead) || other?.dispatch !== undefined || (typeof own?.pr === 'number' && own.pr === other?.pr);
  };
  const waiting: Record<string, number> = {};
  const add = (reason: string, n = 1): void => { waiting[reason] = (waiting[reason] ?? 0) + n; };
  for (const h of plan.held) if (h.reason !== 'running' && !(h.reason === 'grouped' && isPartOf(h.id, h.detail?.[0] ?? ''))) add(h.reason);
  for (const d of plan.deferred) add(d.reason);
  const leftOut = plan.units.length - units.length;
  if (leftOut) add('skipped', leftOut);
  return {
    schema_version: OPTIMIZER_SCHEMA_VERSION,
    session,
    lots: units.map((u) => ({ id: u.id, members: membersOf(u), step: u.step, why: whyLot(u, campaign.get(u.repo)!) })),
    parallelism: { running: plan.scale.live, starting: units.length, reason: leftOut ? `${plan.scale.reason}; the proposal left out ${leftOut}` : plan.scale.reason },
    lot_size: basis.lot,
    ci: basis.ci,
    waiting,
    other_accounts: shareLeftovers(args),
    recompute: nextChange(args),
  };
}
