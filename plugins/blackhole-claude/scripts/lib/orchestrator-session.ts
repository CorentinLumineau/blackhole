// `orchestrator_session` (config-template.md): typed reader for the per-repo thread / worktree / PR
// topology. Absent block = `single` (one issue, one worktree, one PR). The measured personal-repo
// pilot (`SESSION_PILOT_REPOS`) defaults to `batch` until an explicit `granularity` is set.

import type { QueueIssue } from './campaign-status/types.ts';
import { disjointParts } from './wave-share.ts';

export const SESSION_GRANULARITIES = ['single', 'batch', 'initiative'] as const;
export type SessionGranularity = (typeof SESSION_GRANULARITIES)[number];

export const SESSION_HANDOFF_NEXT = ['continue', 'rotate', 'deliver'] as const;
export type SessionHandoffNext = (typeof SESSION_HANDOFF_NEXT)[number];

export const SESSION_HANDOFF_REASONS = ['in-progress', 'guardrail', 'stall', 'lot-complete'] as const;
export type SessionHandoffReason = (typeof SESSION_HANDOFF_REASONS)[number];

export type OrchestratorSession = {
  granularity: SessionGranularity;
  /** Null when the block omitted `granularity` (or the block is absent). */
  declared: SessionGranularity | null;
  /** 5-hour window used only as a guardrail, never as a duration target. */
  guardrail_minutes: number;
  /** Percent of `guardrail_minutes` at which to write a clean rotation handoff. */
  guardrail_percent: number;
  batch_min_issues: number;
  batch_max_issues: number;
};

/** Personal repos that opt into `batch` while `granularity` is unset (issue #3150 pilot). */
export const SESSION_PILOT_REPOS = ['CorentinLumineau/blackhole', 'CorentinLumineau/monorepo'] as const;

export const SESSION_GUARDRAIL_MINUTES = { min: 60, max: 600, default: 300 } as const;
export const SESSION_GUARDRAIL_PERCENT = { min: 1, max: 100, default: 85 } as const;
export const SESSION_BATCH_ISSUES = { min: 5, max: 10 } as const;

export const ORCHESTRATOR_SESSION_DEFAULTS: OrchestratorSession = {
  granularity: 'single',
  declared: null,
  guardrail_minutes: SESSION_GUARDRAIL_MINUTES.default,
  guardrail_percent: SESSION_GUARDRAIL_PERCENT.default,
  batch_min_issues: SESSION_BATCH_ISSUES.min,
  batch_max_issues: SESSION_BATCH_ISSUES.max,
};

const ROOT = 'orchestrator_session';
const KNOWN = ['granularity', 'guardrail_minutes', 'guardrail_percent', 'batch_min_issues', 'batch_max_issues'] as const;

const describe = (value: unknown): string => JSON.stringify(value) ?? String(value);
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

const isGranularity = (value: unknown): value is SessionGranularity =>
  typeof value === 'string' && (SESSION_GRANULARITIES as readonly string[]).includes(value);

const isPilotRepo = (repo: unknown): boolean => typeof repo === 'string' && (SESSION_PILOT_REPOS as readonly string[]).includes(repo);

const parseIntInRange = (raw: unknown, path: string, min: number, max: number): number => {
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < min || raw > max) {
    throw new Error(`${path}: expected an integer ${min}–${max}, got ${describe(raw)}`);
  }
  return raw;
};

const fresh = (): OrchestratorSession => ({ ...ORCHESTRATOR_SESSION_DEFAULTS });

const defaultGranularity = (repo: unknown): SessionGranularity => (isPilotRepo(repo) ? 'batch' : 'single');

/**
 * The `orchestrator_session` block with defaults filled in. An absent block is `single`, or `batch`
 * when `repo` is a pilot repo. An explicit `granularity` always wins. A wrong type or unknown key
 * throws an `Error` that starts with the full key path.
 */
export function readOrchestratorSession(config: Record<string, unknown>): OrchestratorSession {
  const raw = config.orchestrator_session;
  const session = fresh();
  session.granularity = defaultGranularity(config.repo);
  if (raw === undefined) return session;
  if (!isObject(raw)) throw new Error(`${ROOT}: expected an object, got ${describe(raw)}`);
  const extra = Object.keys(raw).find((key) => !(KNOWN as readonly string[]).includes(key));
  if (extra !== undefined) throw new Error(`${ROOT}.${extra}: unknown key`);

  if (raw.granularity !== undefined) {
    if (!isGranularity(raw.granularity)) throw new Error(`${ROOT}.granularity: expected "single", "batch" or "initiative", got ${describe(raw.granularity)}`);
    session.declared = raw.granularity;
    session.granularity = raw.granularity;
  }
  if (raw.guardrail_minutes !== undefined) {
    session.guardrail_minutes = parseIntInRange(raw.guardrail_minutes, `${ROOT}.guardrail_minutes`, SESSION_GUARDRAIL_MINUTES.min, SESSION_GUARDRAIL_MINUTES.max);
  }
  if (raw.guardrail_percent !== undefined) {
    session.guardrail_percent = parseIntInRange(raw.guardrail_percent, `${ROOT}.guardrail_percent`, SESSION_GUARDRAIL_PERCENT.min, SESSION_GUARDRAIL_PERCENT.max);
  }
  if (raw.batch_min_issues !== undefined) session.batch_min_issues = parseIntInRange(raw.batch_min_issues, `${ROOT}.batch_min_issues`, 1, SESSION_BATCH_ISSUES.max);
  if (raw.batch_max_issues !== undefined) session.batch_max_issues = parseIntInRange(raw.batch_max_issues, `${ROOT}.batch_max_issues`, SESSION_BATCH_ISSUES.min, SESSION_BATCH_ISSUES.max);
  if (session.batch_min_issues > session.batch_max_issues) {
    throw new Error(`${ROOT}.batch_min_issues: must be <= batch_max_issues (${session.batch_max_issues}), got ${session.batch_min_issues}`);
  }
  return session;
}

/** Affinity grouping (`proposeGroups`) for a coherent 5–10 issue lot. Initiative packing is `milestoneUnits`. */
export function sessionRequestsAffinityGroups(session: OrchestratorSession): boolean {
  return session.granularity === 'batch';
}

/** One worktree and one PR for the lot (`batch` / `initiative`). `single` keeps `wt-<issue>`. */
export function sessionSharesWorktree(session: OrchestratorSession): boolean {
  switch (session.granularity) {
    case 'single':
      return false;
    case 'batch':
    case 'initiative':
      return true;
    default: {
      const _exhaustive: never = session.granularity;
      throw new Error(`${ROOT}.granularity: ${_exhaustive}`);
    }
  }
}

/** Several lot threads may run at once when compute allows and the lots do not overlap. */
export function sessionAllowsDisjointParallelism(session: OrchestratorSession): boolean {
  return sessionSharesWorktree(session);
}

/** Issue number `worktree-path.ts --issue` should receive: the lot lead when the session shares a worktree. */
export function sessionWorktreeIssue(session: OrchestratorSession, issue: number, groupLead: number | undefined): number {
  return sessionSharesWorktree(session) ? (groupLead ?? issue) : issue;
}

/** Minutes into the 5-hour window at which the guardrail fires (`floor(minutes * percent / 100)`). */
export function guardrailHandoffMinutes(session: OrchestratorSession): number {
  return Math.floor((session.guardrail_minutes * session.guardrail_percent) / 100);
}

/**
 * True when two lots cannot share compute: they share an issue, or `disjointParts` keeps any pair
 * of their members together (path overlap, shared hot file, migration slot, or unknown paths).
 */
export function sessionLotsConflict(
  issues: Record<string, QueueIssue>,
  a: readonly number[],
  b: readonly number[],
  opts: { defaultTouchPaths?: string[]; hotFiles?: string[] } = {},
): boolean {
  if (a.some((n) => b.includes(n))) return true;
  const setA = new Set(a);
  const setB = new Set(b);
  return disjointParts(issues, [...a, ...b], opts).some((part) => part.some((n) => setA.has(n)) && part.some((n) => setB.has(n)));
}

export type SessionHandoff = {
  granularity: SessionGranularity;
  lot_lead: number;
  members: number[];
  started_at: string;
  guardrail_minutes: number;
  guardrail_percent: number;
  remaining_minutes: number;
  worktree_issue: number;
  next: SessionHandoffNext;
  reason: SessionHandoffReason;
};

const elapsedMinutes = (startedAt: string, now: string): number => {
  const start = Date.parse(startedAt);
  const end = Date.parse(now);
  if (!Number.isFinite(start) || !Number.isFinite(end)) throw new Error(`${ROOT} handoff: started_at and now must be ISO-8601 timestamps`);
  return Math.max(0, Math.floor((end - start) / 60_000));
};

const handoffDecision = (args: { lotComplete: boolean; stalled: boolean; elapsed: number; limit: number }): { next: SessionHandoffNext; reason: SessionHandoffReason } => {
  if (args.lotComplete) return { next: 'deliver', reason: 'lot-complete' };
  if (args.stalled) return { next: 'rotate', reason: 'stall' };
  if (args.elapsed >= args.limit) return { next: 'rotate', reason: 'guardrail' };
  return { next: 'continue', reason: 'in-progress' };
};

/** Remaining guardrail and whether the orchestrator should deliver, rotate, or keep the lot. */
export function buildSessionHandoff(args: {
  session: OrchestratorSession;
  lotLead: number;
  members: number[];
  startedAt: string;
  now: string;
  lotComplete?: boolean;
  stalled?: boolean;
}): SessionHandoff {
  const elapsed = elapsedMinutes(args.startedAt, args.now);
  const limit = guardrailHandoffMinutes(args.session);
  const { next, reason } = handoffDecision({
    lotComplete: args.lotComplete === true,
    stalled: args.stalled === true,
    elapsed,
    limit,
  });
  const members = args.members.length ? [...new Set(args.members)].sort((a, b) => a - b) : [args.lotLead];
  return {
    granularity: args.session.granularity,
    lot_lead: args.lotLead,
    members,
    started_at: args.startedAt,
    guardrail_minutes: args.session.guardrail_minutes,
    guardrail_percent: args.session.guardrail_percent,
    remaining_minutes: Math.max(0, limit - elapsed),
    worktree_issue: sessionWorktreeIssue(args.session, args.lotLead, args.lotLead),
    next,
    reason,
  };
}

/** Status-page / doctor one-liner. */
export function formatOrchestratorSession(session: OrchestratorSession, repo?: unknown): string {
  const origin = session.declared !== null ? 'declared' : isPilotRepo(repo) ? 'pilot' : 'default';
  const topology = sessionSharesWorktree(session) ? 'shared-worktree, disjoint-parallel' : 'per-issue';
  return `${session.granularity} (${origin}), ${session.guardrail_minutes}min×${session.guardrail_percent}% guardrail, ${topology}`;
}
