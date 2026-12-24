// `orchestrator_session` (config-template.md): typed reader for the per-repo thread / worktree / PR
// topology. Absent block = `single` (one issue, one worktree, one PR). The measured personal-repo
// pilot (`SESSION_PILOT_REPOS`) defaults to `batch` until an explicit `granularity` is set.

export const SESSION_GRANULARITIES = ['single', 'batch', 'initiative'] as const;
export type SessionGranularity = (typeof SESSION_GRANULARITIES)[number];

export type OrchestratorSession = {
  granularity: SessionGranularity;
  /** Null when the block omitted `granularity` (or the block is absent). */
  declared: SessionGranularity | null;
  slot_minutes: number;
  batch_min_issues: number;
  batch_max_issues: number;
};

/** Personal repos that opt into `batch` while `granularity` is unset (issue #3150 pilot). */
export const SESSION_PILOT_REPOS = ['CorentinLumineau/blackhole', 'CorentinLumineau/monorepo'] as const;

export const SESSION_SLOT_MINUTES = { min: 90, max: 120, default: 120 } as const;
export const SESSION_BATCH_ISSUES = { min: 3, max: 6 } as const;

export const ORCHESTRATOR_SESSION_DEFAULTS: OrchestratorSession = {
  granularity: 'single',
  declared: null,
  slot_minutes: SESSION_SLOT_MINUTES.default,
  batch_min_issues: SESSION_BATCH_ISSUES.min,
  batch_max_issues: SESSION_BATCH_ISSUES.max,
};

const ROOT = 'orchestrator_session';
const KNOWN = ['granularity', 'slot_minutes', 'batch_min_issues', 'batch_max_issues'] as const;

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
  if (raw.slot_minutes !== undefined) session.slot_minutes = parseIntInRange(raw.slot_minutes, `${ROOT}.slot_minutes`, SESSION_SLOT_MINUTES.min, SESSION_SLOT_MINUTES.max);
  if (raw.batch_min_issues !== undefined) session.batch_min_issues = parseIntInRange(raw.batch_min_issues, `${ROOT}.batch_min_issues`, 1, SESSION_BATCH_ISSUES.max);
  if (raw.batch_max_issues !== undefined) session.batch_max_issues = parseIntInRange(raw.batch_max_issues, `${ROOT}.batch_max_issues`, SESSION_BATCH_ISSUES.min, 10);
  if (session.batch_min_issues > session.batch_max_issues) {
    throw new Error(`${ROOT}.batch_min_issues: must be <= batch_max_issues (${session.batch_max_issues}), got ${session.batch_min_issues}`);
  }
  return session;
}

/** Affinity grouping (`proposeGroups`) for a coherent 3–6 issue lot. Initiative packing is `milestoneUnits`. */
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

/** Issue number `worktree-path.ts --issue` should receive: the lot lead when the session shares a worktree. */
export function sessionWorktreeIssue(session: OrchestratorSession, issue: number, groupLead: number | undefined): number {
  return sessionSharesWorktree(session) ? (groupLead ?? issue) : issue;
}

export type SessionHandoff = {
  granularity: SessionGranularity;
  lot_lead: number;
  members: number[];
  started_at: string;
  slot_minutes: number;
  remaining_minutes: number;
  worktree_issue: number;
  next: 'continue' | 'rotate';
};

const elapsedMinutes = (startedAt: string, now: string): number => {
  const start = Date.parse(startedAt);
  const end = Date.parse(now);
  if (!Number.isFinite(start) || !Number.isFinite(end)) throw new Error(`${ROOT} handoff: started_at and now must be ISO-8601 timestamps`);
  return Math.max(0, Math.floor((end - start) / 60_000));
};

/** Slot remaining and whether the orchestrator should write a rotation handoff. */
export function buildSessionHandoff(args: {
  session: OrchestratorSession;
  lotLead: number;
  members: number[];
  startedAt: string;
  now: string;
}): SessionHandoff {
  const remaining = Math.max(0, args.session.slot_minutes - elapsedMinutes(args.startedAt, args.now));
  const members = args.members.length ? [...new Set(args.members)].sort((a, b) => a - b) : [args.lotLead];
  return {
    granularity: args.session.granularity,
    lot_lead: args.lotLead,
    members,
    started_at: args.startedAt,
    slot_minutes: args.session.slot_minutes,
    remaining_minutes: remaining,
    worktree_issue: sessionWorktreeIssue(args.session, args.lotLead, args.lotLead),
    next: remaining === 0 ? 'rotate' : 'continue',
  };
}

/** Status-page / doctor one-liner. */
export function formatOrchestratorSession(session: OrchestratorSession, repo?: unknown): string {
  const origin = session.declared !== null ? 'declared' : isPilotRepo(repo) ? 'pilot' : 'default';
  const topology = sessionSharesWorktree(session) ? 'shared-worktree' : 'per-issue';
  return `${session.granularity} (${origin}), ${session.slot_minutes} min slot, ${topology}`;
}
