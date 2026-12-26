import { isDeepStrictEqual } from 'node:util';
import { awaitsAcceptance } from './author-trust.ts';
import { latestRoute, type RouteFlags } from './route-artifacts.ts';
import { validateRouter } from './worker-json/validators/router.ts';

// Pure planning for scripts/record-route.ts: the router return plus the two parsed state files
// give the candidate contents of both, or a refusal reason. The ledger row is the one the Triage
// step of orchestrator-runtime.md describes; `latestRoute` prefers the highest ledger id, so the
// row and the queue `route` are always planned together.

type State = Record<string, any>;

export type RecordRoutePlan =
  | { ok: false; reason: string }
  | { ok: true; recorded: false }
  | { ok: true; recorded: true; id: string; ledger: State; queue: State };

export type RecordRouteInput = {
  input: unknown;
  ledger: State | null;
  queue: State | null;
  issue: number;
  now: string;
};

export const ROUTER_ATTEMPT_LIMIT = 2;
export const ROUTER_PARK_NOTE = 'awaiting-user: router never recorded a route';

const idNumber = (id: unknown): number => Number(String(id ?? '').replace(/\D/g, '')) || 0;

export const planRecordRoute = ({ input, ledger, queue, issue, now }: RecordRouteInput): RecordRoutePlan => {
  const errors = validateRouter(input);
  if (errors.length > 0) return { ok: false, reason: `invalid router return: ${errors.join('; ')}` };
  const routed = input as { status: string; route: RouteFlags; trigger: string; local_analyze?: unknown; rationale?: string };
  if (routed.status !== 'routed') return { ok: false, reason: `router return status is "${routed.status}", not "routed"` };
  if (!queue?.issues?.[String(issue)]) return { ok: false, reason: `issue #${issue} is not in queue.json` };
  if (awaitsAcceptance(queue.issues[String(issue)])) return { ok: false, reason: `issue #${issue} waits for the owner to accept it` };

  const base: State = ledger ?? { next_id: 1, findings: [] };
  if (isDeepStrictEqual(latestRoute(base, queue, issue), routed.route) && isDeepStrictEqual(queue.issues[String(issue)].route, routed.route)) {
    return { ok: true, recorded: false };
  }

  const rows: State[] = base.routing_decisions ?? [];
  const next = Math.max(Number(base.next_routing_id) || 1, ...rows.map((r) => idNumber(r.id) + 1));
  const id = `R-${String(next).padStart(5, '0')}`;
  const row: State = { id, issue_ref: issue, trigger: routed.trigger, route: routed.route, local_analyze: routed.local_analyze ?? null };
  if (routed.rationale !== undefined) row.rationale = routed.rationale;
  row.created_at = now;

  const nextLedger = { ...base, refreshed_at: now, next_routing_id: next + 1, routing_decisions: [...rows, row] };
  // A recorded route ends the router loop, so the spawn counter goes with it.
  // The park note `planRouterAttempt` wrote goes with it, or `drainStep` would keep holding the entry for the owner.
  const { router_attempts: _spawned, ...kept } = queue.issues[String(issue)];
  const { notes, ...rest } = kept;
  const entry = notes === ROUTER_PARK_NOTE ? rest : kept;
  const nextQueue = { ...queue, refreshed_at: now, issues: { ...queue.issues, [String(issue)]: { ...entry, route: routed.route } } };
  return { ok: true, recorded: true, id, ledger: nextLedger, queue: nextQueue };
};

export type RouterAttemptInput = { queue: State | null; issue: number; now: string };
export type RouterAttemptPlan = { ok: false; reason: string } | { ok: true; recorded: true; queue: State };

/** Counts one router spawn for an entry with no route; the spawn that reaches the limit parks it for the owner (`drainStep` reads the note). */
export const planRouterAttempt = ({ queue, issue, now }: RouterAttemptInput): RouterAttemptPlan => {
  const entry = queue?.issues?.[String(issue)];
  if (!queue || !entry) return { ok: false, reason: `issue #${issue} is not in queue.json` };
  if (awaitsAcceptance(entry)) return { ok: false, reason: `issue #${issue} waits for the owner to accept it` };
  if (entry.route) return { ok: false, reason: `issue #${issue} already has a recorded route; no router spawn to count` };
  const attempts = (entry.router_attempts ?? 0) + 1;
  const next = { ...entry, router_attempts: attempts, ...(attempts >= ROUTER_ATTEMPT_LIMIT ? { notes: ROUTER_PARK_NOTE } : {}) };
  return { ok: true, recorded: true, queue: { ...queue, refreshed_at: now, issues: { ...queue.issues, [String(issue)]: next } } };
};
