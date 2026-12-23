import type { Manifest } from '../carry-staged-artifacts.ts';
import { scriptCommand } from '../script-command.ts';
import { collectDocCarry, dispatchGaps } from '../route-artifacts.ts';
import { resolveBudgetSettings } from './budget.ts';
import { workerCapOf } from '../run-context.ts';
import { SECURITY_WITHHELD, type SecurityLookup } from './security-text.ts';
import { decisionsMode, retiredSleepModeWarning, wakeBatch, type PendingDecision } from './pending-decisions.ts';
import { buildParallelWork, parallelRows, type ParallelInput } from './parallel-rows.ts';
import type { QueueJson } from './types.ts';
import type { DocCarry, DocLifecycle, PendingRow, RunPanel } from './types.ts';

// The status page's Run panel (route, decisions, coordination) and its "Decisions waiting for
// you" list. Pure: `collect.ts` reads `run-context.json` and `pending-decisions.json`.

/** The Run panel's rows, always all of them, in this order: the coverage contract names them. */
export const RUN_ROW_KEYS = ['Run route', 'Decisions', 'Coordination', 'Doc carry', 'Docs lifecycle', 'Parallel workers', 'Worker slots', 'Lanes'] as const;

/** `pending-decisions.json` as read: its decisions, or why it could not be read. */
export type PendingRead = PendingDecision[] | { error: string };

/**
 * One issue's promised routes and manifest. `done` issues feed only the history tail; `unrouted`
 * (no route, no manifest) and `unreadable` (malformed manifest) are counted, never hidden.
 */
export type DocCarryIssue = { issue: number; promised: string[]; manifest: Manifest | null; done?: boolean; phase?: string; unrouted?: boolean; unreadable?: boolean };

/** How many issues with a gap the Doc carry row names before `+N more`. */
const DOC_CARRY_GAPS_SHOWN = 3;

/** Phases past `handle`, where a promised route with no staged entry is a real silent stop; later first. */
const GAP_PHASE_RANK: Record<string, number> = { plan: 1, implement: 2, review: 3 };

/**
 * Routes promised vs staged and docs carried over the live (not done) issues, merged history kept
 * apart; null when docs governance is off. Only live issues past `handle` count: a handle-phase
 * issue has staged nothing yet, so counting its promised routes would read as missing work.
 */
export function buildDocCarry(input: {
  enabled: boolean;
  issues: DocCarryIssue[];
  isCarried: (targetPath: string) => boolean;
  unpromotedMerged?: number;
}): DocCarry | null {
  if (!input.enabled) return null;
  const out: DocCarry = {
    promised: 0,
    staged: 0,
    carried: 0,
    unrouted: [],
    unreadable: 0,
    gaps: [],
    history: null,
    ...(input.unpromotedMerged !== undefined ? { unpromoted_merged: input.unpromotedMerged } : {}),
  };
  for (const i of input.issues) {
    if (i.done) {
      if (!i.manifest) continue;
      const hist = (out.history ??= { promised: 0, staged: 0 });
      hist.promised += i.promised.length;
      hist.staged += i.promised.length - dispatchGaps(i.promised, i.manifest).length;
      continue;
    }
    if ((GAP_PHASE_RANK[i.phase ?? ''] ?? 0) === 0) continue;
    if (i.unrouted) {
      out.unrouted.push(i.issue);
      continue;
    }
    if (i.unreadable) {
      out.unreadable++;
      continue;
    }
    const staged = i.promised.length - dispatchGaps(i.promised, i.manifest).length;
    out.promised += i.promised.length;
    out.staged += staged;
    out.carried += collectDocCarry(i.manifest, input.isCarried).carried;
    if (staged < i.promised.length) out.gaps.push({ issue: i.issue, staged, promised: i.promised.length });
  }
  const rank = (n: number): number => GAP_PHASE_RANK[input.issues.find((i) => i.issue === n)?.phase ?? ''] ?? 0;
  out.gaps.sort((a, b) => rank(b.issue) - rank(a.issue) || b.issue - a.issue);
  return out;
}

/** `buildDocCarry`'s result, why it could not be read, or null/absent when docs governance is off. */
export type DocCarryRead = DocCarry | { error: string } | null;

/**
 * Archivable and skipped deprecated-doc counts (`planArchive`) plus the open `docs-lifecycle: archive`
 * task number; null when docs governance is off or `documentation/` is absent.
 */
export function buildDocLifecycle(input: {
  enabled: boolean;
  archivable: number;
  skipped: number;
  task: number | null;
  docHealth?: {
    doc_debt: 'yes' | 'no';
    lifecycle_debt: number;
    decision_log_silent_prs: number;
  } | null;
}): DocLifecycle | null {
  if (!input.enabled) return null;
  return {
    archivable: input.archivable,
    skipped: input.skipped,
    task: input.task,
    ...(input.docHealth
      ? {
          doc_debt: input.docHealth.doc_debt,
          lifecycle_debt: input.docHealth.lifecycle_debt,
          decision_log_silent_prs: input.docHealth.decision_log_silent_prs,
        }
      : {}),
  };
}

/** `buildDocLifecycle`'s result, why it could not be read, or null/absent when docs governance is off or `documentation/` is absent. */
export type DocLifecycleRead = DocLifecycle | { error: string } | null;

const record = (v: unknown): Record<string, unknown> | null => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);

function readRoute(runContext: unknown): RunPanel['route'] {
  const file = record(runContext);
  const route = record(file?.route);
  if (!route || typeof route.pattern !== 'string') return null;
  const host = record(record(file?.context)?.host);
  return {
    host: str(host?.value),
    pattern: route.pattern,
    state_store: str(route.state_store),
    question_channel: str(route.question_channel),
    forge_channel: str(route.forge_channel),
    missing: Array.isArray(route.missing) ? route.missing.filter((m): m is string => typeof m === 'string') : [],
    refreshed_at: str(file?.refreshed_at),
    worker_cap: workerCapOf(file),
  };
}

function readMercureUnreviewed(runContext: unknown): RunPanel['mercure_unreviewed'] {
  const mercure = record(record(record(runContext)?.companions)?.mercure);
  const [installed, reviewed] = [str(mercure?.installed), str(mercure?.reviewed)];
  return mercure?.unreviewed === true && installed && reviewed ? { installed, reviewed } : null;
}

export function buildRunPanel(input: {
  config: Record<string, unknown>;
  runContext: unknown;
  pending: PendingRead;
  docCarry?: DocCarryRead;
  docLifecycle?: DocLifecycleRead;
  parallel?: { queue: QueueJson; read: ParallelInput };
}): RunPanel {
  const settings = resolveBudgetSettings(input.config);
  const unreadable = !Array.isArray(input.pending);
  const dc = input.docCarry ?? null;
  const dcError = dc !== null && 'error' in dc ? dc.error : null;
  const dl = input.docLifecycle ?? null;
  const dlError = dl !== null && 'error' in dl ? dl.error : null;
  return {
    route: readRoute(input.runContext),
    decisions_mode: decisionsMode(input.config),
    retired_sleep_mode: retiredSleepModeWarning(input.config) !== null,
    parked: Array.isArray(input.pending) ? input.pending.length : null,
    parked_error: unreadable ? (input.pending as { error: string }).error : null,
    coordination: settings.budget ? { ...settings.budget.coordination } : null,
    coordination_invalid: settings.invalid,
    doc_carry: dc !== null && !dcError ? (dc as DocCarry) : null,
    doc_carry_error: dcError,
    doc_lifecycle: dl !== null && !dlError ? (dl as DocLifecycle) : null,
    doc_lifecycle_error: dlError,
    mercure_unreviewed: readMercureUnreviewed(input.runContext),
    parallel: input.parallel ? buildParallelWork(input.parallel.queue, input.parallel.read) : null,
  };
}

/** What every surface tells the owner to run when decisions wait (`decision-parking.md` § Decide round). */
export const DECIDE_HINT = 'run /blackhole decide';

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

function routeValue(p: RunPanel): string {
  const r = p.route;
  if (!r) return `not recorded (${scriptCommand('run-context.ts')} writes it)`;
  const parts = [`pattern ${r.pattern}`, `host ${r.host ?? 'unknown'}`, `state ${r.state_store ?? 'unknown'}`, `questions ${r.question_channel ?? 'unknown'}`, `forge ${r.forge_channel ?? 'none'}`];
  if (r.worker_cap !== null) parts.push(`worker cap ${r.worker_cap} (git worktree add blocked)`);
  if (r.missing.length) parts.push(`missing ${r.missing.join(', ')}`);
  if (p.mercure_unreviewed) parts.push(`mercure ${p.mercure_unreviewed.installed} unreviewed (reviewed ${p.mercure_unreviewed.reviewed})`);
  return parts.join(' · ');
}

function coordinationValue(p: RunPanel): string {
  const c = p.coordination;
  if (!c) return `unknown — usage_budget invalid: ${p.coordination_invalid ?? 'no reason recorded'}`;
  if (c.role === 'manager') return 'manager · grants worker slots to its peer sessions';
  if (c.role === 'peer') return `peer of ${c.manager_session} · ${plural(c.peer_floor, 'worker')} before a grant`;
  return 'solo';
}

const namedShown = (items: string[]): string => {
  const more = items.length - DOC_CARRY_GAPS_SHOWN;
  return `${items.slice(0, DOC_CARRY_GAPS_SHOWN).join(', ')}${more > 0 ? ` +${more} more` : ''}`;
};

function docCarryValue(p: RunPanel): string {
  if (p.doc_carry_error) return `unreadable (${p.doc_carry_error})`;
  const d = p.doc_carry;
  if (!d) return 'off (docs governance off)';
  const parts = [`routes promised ${d.promised}`, `staged ${d.staged}`, `docs carried ${d.carried}`];
  if (d.unrouted.length) parts.push(`unrouted ${namedShown(d.unrouted.map((n) => `#${n}`))}`);
  if (d.unreadable) parts.push(`unreadable ${d.unreadable}`);
  if (d.gaps.length) {
    parts.push(`gaps: ${namedShown(d.gaps.map((g) => `#${g.issue} ${g.staged}/${g.promised}`))}`);
  }
  if (d.history) parts.push(`history: ${d.history.staged}/${d.history.promised} routes staged`);
  if (d.unpromoted_merged) parts.push(`unpromoted_merged ${d.unpromoted_merged}`);
  return parts.join(' · ');
}

function docLifecycleValue(p: RunPanel): string {
  if (p.doc_lifecycle_error) return `unreadable (${p.doc_lifecycle_error})`;
  const d = p.doc_lifecycle;
  if (!d) return 'off (docs governance off / no documentation/)';
  const parts = [`${d.archivable} archivable (${d.task !== null ? `task #${d.task}` : 'not filed'})`];
  if (d.doc_debt !== undefined) parts.push(`doc_debt ${d.doc_debt}`);
  if (d.lifecycle_debt !== undefined) parts.push(`lifecycle_debt ${d.lifecycle_debt}`);
  if (d.decision_log_silent_prs !== undefined) parts.push(`decision_log_silent_prs ${d.decision_log_silent_prs}`);
  return parts.join(' · ');
}

/** The panel as key/value rows: the text dashboard, `--html` and the `run` dataset all print these. */
export function runRows(p: RunPanel): Array<{ key: string; value: string }> {
  const parked =
    p.parked === null ? `parked decisions unreadable: ${p.parked_error}` : p.parked ? `${p.parked} waiting — ${DECIDE_HINT}` : 'none waiting';
  const values: Record<(typeof RUN_ROW_KEYS)[number], string> = {
    'Run route': routeValue(p),
    Decisions: [p.decisions_mode, parked, ...(p.retired_sleep_mode ? ['retired sleep_mode ignored'] : [])].join(' · '),
    Coordination: coordinationValue(p),
    'Doc carry': docCarryValue(p),
    'Docs lifecycle': docLifecycleValue(p),
    ...parallelRows(p.parallel),
  };
  return RUN_ROW_KEYS.map((key) => ({ key, value: values[key] }));
}

/** The parked decisions in the decide round's order (`wakeBatch`); none when the file is unreadable. */
export function pendingRows(pending: PendingRead, withhold: SecurityLookup | null = null): PendingRow[] {
  if (!Array.isArray(pending)) return [];
  return wakeBatch(pending).cards.flat().map((d) => ({
    id: d.id,
    question: withhold && d.blocks.some((n) => withhold(n)) ? SECURITY_WITHHELD : d.question,
    recommended: d.options[d.recommended]?.label ?? '',
    waiting_items: d.waiting_items,
    gate: d.gate ?? null,
    created_at: d.created_at,
  }));
}
