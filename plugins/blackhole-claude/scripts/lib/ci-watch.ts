import { isDeepStrictEqual } from 'util';
import { isSameRepoKey } from './campaign-status/queue.ts';
import type { CiWatch, QueueIssue, QueueJson } from './campaign-status/types.ts';
import type { ForgeCheck } from './forge-adapter/types.ts';
import { ciVerdict, gateCheck, PASSING, withoutSupersededRuns, type CiVerdict } from './merge-gate/ci-verdict.ts';
import { isCiRead } from './pareto-order.ts';

// `pipeline.ci_mode: async` (`ci-pipeline.md`): what a campaign remembers about the remote CI of its open pull
// requests, so no turn waits for it. `scripts/ci-drain.ts` does the reads and is the only writer of `ci_watch`; the forge
// sync only removes one whose head was replaced. `drainStep` reads it. It says when to look again, never that a merge is allowed: the merge gate reads CI itself.

export const CI_MODES = ['blocking', 'async'] as const;
export type CiMode = (typeof CI_MODES)[number];

const ROOT = 'pipeline';

/** `pipeline.ci_mode`, `blocking` when absent. A wrong type or an unknown key throws with the full key path. */
export function readCiMode(config: Record<string, unknown>): CiMode {
  const raw = config[ROOT];
  if (raw === undefined) return 'blocking';
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error(`${ROOT}: expected an object, got ${JSON.stringify(raw)}`);
  const extra = Object.keys(raw).find((key) => key !== 'ci_mode');
  if (extra !== undefined) throw new Error(`${ROOT}.${extra}: unknown key`);
  const mode = (raw as { ci_mode?: unknown }).ci_mode;
  if (mode === undefined) return 'blocking';
  const known = CI_MODES.find((m) => m === mode);
  if (!known) throw new Error(`${ROOT}.ci_mode: expected "blocking" or "async", got ${JSON.stringify(mode)}`);
  return known;
}

/** The issues as a `blocking` campaign plans them: a watch left over from `async` holds nothing. */
export function withoutCiWatch(issues: Record<string, QueueIssue>): Record<string, QueueIssue> {
  return Object.fromEntries(Object.entries(issues).map(([key, { ci_watch: _left, ...issue }]) => [key, issue]));
}

/** How long one head may wait before the drain reports it `stuck`, to be diagnosed instead of waited for. */
export const STUCK_AFTER_MS = 2 * 60 * 60 * 1000;

const STATE_OF = { pending: 'awaiting-ci', green: 'ready', red: 'needs-fix' } as const;

/** The watch after one read of `head`. Another pull request or head starts over, so a verdict never outlives the commit it was read on. */
export function nextCiWatch(prev: CiWatch | undefined, read: { pr: number; head: string; verdict: CiVerdict['verdict'] }, now: string): CiWatch {
  const state = STATE_OF[read.verdict];
  const same = prev && prev.pr === read.pr && prev.head === read.head ? prev : undefined;
  const waiting = state === 'awaiting-ci';
  if (same?.state === state) return waiting ? withStuck(same, now) : same;
  // A rerun on a settled head is a new wait.
  const since = same && !(waiting && same.settled_at !== null) ? same.awaiting_since : now;
  // A new head or a new state never carries `stuck`: a green result or a push ends it.
  return { pr: read.pr, head: read.head, state, awaiting_since: since, settled_at: waiting ? null : now };
}

/** A head that has waited `STUCK_AFTER_MS` is marked `stuck`, so the queue keeps what the drain report says. The mark stays until the state or the head changes. */
function withStuck(watch: CiWatch, now: string): CiWatch {
  if (watch.stuck || Date.parse(now) - Date.parse(watch.awaiting_since) < STUCK_AFTER_MS) return watch;
  return { ...watch, stuck: true };
}

/**
 * The CI verdict the drain records. An owner gate that failed is left out: it waits for a person, which no fix round
 * answers, and the merge gate reads it itself. One still running keeps the head waiting like any check.
 */
export function drainVerdict(checks: ForgeCheck[], options: { requiredChecks?: string[]; ignoredChecks?: string[]; gateWorkflows?: string[] }): CiVerdict {
  const isGate = gateCheck(options.gateWorkflows ?? []);
  const isRefusedGate = (c: ForgeCheck): boolean => isGate(c.name) && c.status === 'COMPLETED' && !PASSING.has(c.conclusion ?? '');
  const current = withoutSupersededRuns(checks);
  const remaining = current.filter((c) => !isRefusedGate(c));
  const keptNames = new Set(remaining.map((c) => c.name));
  const refused = new Set(current.filter((c) => isRefusedGate(c) && !keptNames.has(c.name)).map((c) => c.name));
  return ciVerdict(remaining, {
    requiredChecks: (options.requiredChecks ?? []).filter((name) => !refused.has(name)),
    ignoredChecks: options.ignoredChecks,
  });
}

/** The campaign's own open pull requests with the issues each closes, as far as `isCiRead` counts them. */
export function watchedPrs(issues: Record<string, QueueIssue>): Map<number, number[]> {
  const out = new Map<number, number[]>();
  for (const [key, issue] of Object.entries(issues)) {
    if (!isSameRepoKey(key) || typeof issue.pr !== 'number' || !isCiRead(issue)) continue;
    out.set(issue.pr, [...(out.get(issue.pr) ?? []), Number(key)]);
  }
  return out;
}

export type CiRead = { head: string; verdict: CiVerdict['verdict']; failing: string[]; pending: string[] };
export type CiDrainRow = CiWatch & { issues: number[]; failing?: string[]; pending?: string[]; stuck?: true; started_meanwhile: string[] };
/** An accepted wave as `pace-log.jsonl` keeps it: when, and the units it started. */
export type StartedWave = { at: string; units: string[] };

/**
 * Applies one read per pull request to the queue: every issue the pull request closes gets the same watch, and a merged
 * issue's watch ends `merged`. A pull request missing from `reads` keeps what it had. `written` is false when nothing changed.
 */
export function planCiDrain({ queue, reads, waves = [], now }: { queue: QueueJson; reads: ReadonlyMap<number, CiRead>; waves?: StartedWave[]; now: string }): { queue: QueueJson; written: boolean; rows: CiDrainRow[] } {
  const issues = { ...(queue.issues ?? {}) };
  const rows: CiDrainRow[] = [];
  let written = false;
  const put = (n: number, watch: CiWatch) => {
    if (isDeepStrictEqual(issues[String(n)].ci_watch, watch)) return;
    issues[String(n)] = { ...issues[String(n)], ci_watch: watch };
    written = true;
  };
  for (const [key, issue] of Object.entries(issues)) {
    if (!isSameRepoKey(key)) continue;
    if (issue.status === 'merged' && issue.ci_watch && issue.ci_watch.state !== 'merged') put(Number(key), { ...issue.ci_watch, state: 'merged' });
  }
  for (const [pr, members] of watchedPrs(issues)) {
    const read = reads.get(pr);
    if (!read) continue;
    // An issue that joined the pull request later takes the watch the others already have.
    const prev = members.map((n) => issues[String(n)].ci_watch).find((w) => w?.pr === pr && w.head === read.head);
    const watch = nextCiWatch(prev, { pr, ...read }, now);
    for (const n of members) put(n, watch);
    const until = Date.parse(watch.settled_at ?? now);
    const since = Date.parse(watch.awaiting_since);
    const meanwhile = waves.filter((w) => Date.parse(w.at) >= since && Date.parse(w.at) <= until).flatMap((w) => w.units);
    const own = (id: string): boolean => members.some((n) => id.endsWith(`#${n}`));
    rows.push({
      ...watch,
      issues: members,
      ...(watch.state === 'needs-fix' ? { failing: read.failing } : {}),
      ...(watch.state === 'awaiting-ci' ? { pending: read.pending } : {}),
      started_meanwhile: [...new Set(meanwhile)].filter((id) => !own(id)),
    });
  }
  return { queue: written ? { ...queue, issues, refreshed_at: now } : queue, written, rows };
}
