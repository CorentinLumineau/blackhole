import { mapWithConcurrency } from './bounded-concurrency.ts';
import { pick } from './usage-budget.ts';
import { DEFAULT_QUEUE_ALLOWANCE, type CiCapacity } from './ci-capacity.ts';

// The forge side of the CI-capacity reading (ci-capacity.ts judges it). `ci_capacity.lanes` are
// runner labels the consumer's own PR gate needs; a runner or job counts when it carries any of them,
// so nothing here assumes a runner layout. Fail-open: any forge error is no reading and a warning.

export type CiCapacityConfig = { enabled: boolean; lanes: string[] };

/** `ci_capacity`: absent block or key means the defaults (off, no lanes); a wrong type throws with the key path. */
export const resolveCiCapacityConfig = (config: Record<string, unknown>): CiCapacityConfig => {
  const raw = config.ci_capacity;
  if (raw !== undefined && (typeof raw !== 'object' || raw === null || Array.isArray(raw))) throw new Error('ci_capacity must be an object');
  const block = (raw ?? {}) as Record<string, unknown>;
  const lanes = pick<string[]>(block, 'lanes', 'ci_capacity.lanes', [], (v) => Array.isArray(v) && v.every((l) => typeof l === 'string' && l.trim() !== ''), 'a list of non-empty labels');
  return {
    enabled: pick(block, 'enabled', 'ci_capacity.enabled', false, (v) => typeof v === 'boolean', 'a boolean'),
    lanes: [...new Set(lanes)],
  };
};

type Labelled = { labels?: unknown };

const labelNames = (item: Labelled): string[] =>
  Array.isArray(item.labels) ? item.labels.map((l) => (typeof l === 'string' ? l : (l as { name?: unknown } | null)?.name)).filter((n): n is string => typeof n === 'string') : [];

const inLanes = (item: Labelled, lanes: string[]): boolean => labelNames(item).some((n) => lanes.includes(n));

const listOf = (payload: unknown, key: string): Record<string, unknown>[] => {
  const list = (payload as Record<string, unknown> | null)?.[key];
  if (!Array.isArray(list)) throw new Error(`forge answer has no "${key}" list`);
  return list as Record<string, unknown>[];
};

/** Online runners in the lanes, split by whether they run a job. */
export const countRunners = (payload: unknown, lanes: string[]): { idle: number; busy: number } => {
  const runners = listOf(payload, 'runners').filter((r) => r.status === 'online' && inLanes(r, lanes));
  const busy = runners.filter((r) => r.busy === true).length;
  return { idle: runners.length - busy, busy };
};

/** Queued jobs in the lanes out of one run's job list. */
export const countQueuedJobs = (payload: unknown, lanes: string[]): number => listOf(payload, 'jobs').filter((j) => j.status === 'queued' && inLanes(j, lanes)).length;

/**
 * Runs whose jobs are looked at one by one, queued and in-progress together. A queued run past the cap
 * counts as one queued job; an in-progress run past it counts none, as its queued jobs are unknown.
 */
export const MAX_RUNS_INSPECTED = 10;

const RUN_STATUSES = ['queued', 'in_progress'] as const;

export type ForgeGet = (endpoint: string) => unknown;
export type AsyncForgeGet = (endpoint: string) => Promise<unknown> | unknown;

const CI_CAPACITY_CONCURRENCY = 6;

/** Total time the whole reading may take; it makes up to 13 forge calls. */
export const CI_CAPACITY_DEADLINE_MS = 60_000;

/**
 * Bounds a forge call with one shared deadline: each call gets the time left as its own timeout, and a
 * call started past the deadline throws without running. Lives in the script, not at the call site, so
 * it holds on platforms without GNU `timeout`.
 */
export const withDeadline = (call: (endpoint: string, timeoutMs: number) => unknown, budgetMs: number, now: () => number = Date.now): ForgeGet => {
  const deadline = now() + budgetMs;
  return (endpoint) => {
    const left = deadline - now();
    if (left <= 0) throw new Error(`forge reading exceeded its ${budgetMs}ms deadline`);
    return call(endpoint, left);
  };
};

/** Async counterpart to `withDeadline`. */
export const withDeadlineAsync = (
  call: (endpoint: string, timeoutMs: number) => Promise<unknown> | unknown,
  budgetMs: number,
  now: () => number = Date.now,
): AsyncForgeGet => {
  const deadline = now() + budgetMs;
  return async (endpoint) => {
    const left = deadline - now();
    if (left <= 0) throw new Error(`forge reading exceeded its ${budgetMs}ms deadline`);
    return await call(endpoint, left);
  };
};

/**
 * Reads `{idle_runners, busy_runners, queued_jobs, queue_allowance}` for the lanes from GitHub's REST
 * API: one call for the runners, one per run status (queued, then in progress: a running run can still
 * hold queued jobs), one per run (capped, queued runs first) for its jobs.
 * Returns the reading, or null and a warning on any error or when no lane is configured.
 */
export const readCiCapacity = (repo: string, config: CiCapacityConfig, get: ForgeGet): { capacity: CiCapacity | null; warning: string | null } => {
  if (config.lanes.length === 0) return { capacity: null, warning: 'ci capacity unread, workers unchanged: ci_capacity.lanes is empty' };
  try {
    const { idle, busy } = countRunners(get(`repos/${repo}/actions/runners?per_page=100`), config.lanes);
    const runs = new Map<string, { id: unknown; queued: boolean }>();
    for (const status of RUN_STATUSES) {
      for (const run of listOf(get(`repos/${repo}/actions/runs?status=${status}&per_page=100`), 'workflow_runs')) {
        if (!runs.has(String(run.id))) runs.set(String(run.id), { id: run.id, queued: status === 'queued' });
      }
    }
    const all = [...runs.values()];
    let queued = all.slice(MAX_RUNS_INSPECTED).filter((run) => run.queued).length;
    for (const run of all.slice(0, MAX_RUNS_INSPECTED)) {
      queued += countQueuedJobs(get(`repos/${repo}/actions/runs/${String(run.id)}/jobs?per_page=100`), config.lanes);
    }
    return { capacity: { idle_runners: idle, busy_runners: busy, queued_jobs: queued, queue_allowance: DEFAULT_QUEUE_ALLOWANCE }, warning: null };
  } catch (error) {
    return { capacity: null, warning: `ci capacity unread, workers unchanged: ${error instanceof Error ? error.message : String(error)}` };
  }
};

/** Async counterpart to `readCiCapacity`: overlaps runners and run-status reads, then inspects per-run jobs with bounded concurrency. */
export const readCiCapacityAsync = async (
  repo: string,
  config: CiCapacityConfig,
  get: AsyncForgeGet,
  concurrency: number = CI_CAPACITY_CONCURRENCY,
): Promise<{ capacity: CiCapacity | null; warning: string | null }> => {
  if (config.lanes.length === 0) return { capacity: null, warning: 'ci capacity unread, workers unchanged: ci_capacity.lanes is empty' };
  try {
    const [runnersPayload, ...statusPayloads] = await Promise.all([
      get(`repos/${repo}/actions/runners?per_page=100`),
      ...RUN_STATUSES.map((status) => get(`repos/${repo}/actions/runs?status=${status}&per_page=100`)),
    ]);
    const { idle, busy } = countRunners(runnersPayload, config.lanes);
    const runs = new Map<string, { id: unknown; queued: boolean }>();
    for (let i = 0; i < RUN_STATUSES.length; i++) {
      const status = RUN_STATUSES[i]!;
      for (const run of listOf(statusPayloads[i], 'workflow_runs')) {
        if (!runs.has(String(run.id))) runs.set(String(run.id), { id: run.id, queued: status === 'queued' });
      }
    }
    const all = [...runs.values()];
    const overflowQueued = all.slice(MAX_RUNS_INSPECTED).filter((run) => run.queued).length;
    const inspectedCounts = await mapWithConcurrency(
      all.slice(0, MAX_RUNS_INSPECTED),
      concurrency,
      async (run) => countQueuedJobs(await get(`repos/${repo}/actions/runs/${String(run.id)}/jobs?per_page=100`), config.lanes),
    );
    const queued = overflowQueued + inspectedCounts.reduce((sum, n) => sum + n, 0);
    return { capacity: { idle_runners: idle, busy_runners: busy, queued_jobs: queued, queue_allowance: DEFAULT_QUEUE_ALLOWANCE }, warning: null };
  } catch (error) {
    return { capacity: null, warning: `ci capacity unread, workers unchanged: ${error instanceof Error ? error.message : String(error)}` };
  }
};
