import { summarizeAgentWait, type AgentWaitReading } from './agent-wait.ts';
import { DONE_STATUSES } from './campaign-status/queue.ts';
import type { QueueIssue, QueueJson } from './campaign-status/types.ts';
import type { DecisionEvent } from './decision-events.ts';
import { SAME_WINDOW_SECONDS, type WeeklyReading } from './usage-budget.ts';

// How well a campaign turns its budget into merged issues (`optimizer.md` § Metrics), from the files it already keeps.
// Pure. A figure nothing was read for is null, never 0.

const DAY_MS = 24 * 60 * 60_000;

export type IdleWindow = {
  account: string | null;
  resets_at: string;
  /** Points of the weekly budget left at the last reading, up to the target. */
  unused_pct: number;
  /** How long before the reset that reading was taken: what was spent after it is not in `unused_pct`. */
  read_hours_before: number;
};
export type OptimizerMetrics = {
  days: number;
  clearance: { merged_issues: number; per_day: number; open: number; days_left: number | null };
  idle_budget: { target_pct: number; mean_unused_pct: number | null; windows: IdleWindow[] };
  ci_wait: { median_minutes: number | null; pull_requests: number; without_reading: number; waiting_now: number };
  rework: { rate: number | null; reworked: number; pull_requests: number };
};

export type MetricsInput = {
  queue: QueueJson;
  events: DecisionEvent[];
  history: WeeklyReading[];
  waits: AgentWaitReading[];
  /** `usage_budget.weekly.target_at_reset`, or null to count up to 100 %. */
  target: number | null;
  days: number;
  nowMs: number;
};

/** The weekly windows that ended in the period, each by its last reading. Resets of one account within `SAME_WINDOW_SECONDS` are one window. */
function endedWindows(history: WeeklyReading[], fromS: number, nowS: number, target: number): IdleWindow[] {
  const last: WeeklyReading[] = [];
  for (const r of [...history].sort((a, b) => a.observed_at - b.observed_at)) {
    const at = last.findIndex((x) => x.account === r.account && Math.abs(x.resets_at - r.resets_at) < SAME_WINDOW_SECONDS);
    if (at === -1) last.push(r);
    else last[at] = r;
  }
  return last.filter((r) => r.resets_at > fromS && r.resets_at <= nowS).sort((a, b) => a.resets_at - b.resets_at).map((r) => ({
    account: r.account ?? null,
    resets_at: new Date(r.resets_at * 1000).toISOString(),
    unused_pct: Math.max(0, target - r.used_percentage),
    read_hours_before: Math.max(0, (r.resets_at - r.observed_at) / 3600),
  }));
}

export function optimizerMetrics({ queue, events, history, waits, target, days, nowMs }: MetricsInput): OptimizerMetrics {
  const from = nowMs - days * DAY_MS;
  const issues = Object.entries(queue.issues ?? {});
  const merged = new Set(events.filter((e) => e.action === 'merge' && Date.parse(e.ts) >= from && Date.parse(e.ts) <= nowMs).flatMap((e) => e.refs.issues));
  const open = issues.filter(([, i]) => !DONE_STATUSES.includes(i.status ?? '')).length;
  const per_day = merged.size / days;

  // The issues of one pull request share its rounds, so it counts once.
  const rounds = new Map<string, number>();
  for (const [key, i] of issues) {
    const n = roundsOf(i);
    const pr = i.pr ? `pr ${i.pr}` : key;
    if (merged.has(Number(key)) && n !== null) rounds.set(pr, Math.max(rounds.get(pr) ?? 0, n));
  }
  const reworked = [...rounds.values()].filter((n) => n > 0).length;

  const windows = endedWindows(history, from / 1000, nowMs / 1000, target ?? 100);
  const wait = summarizeAgentWait(waits, new Date(nowMs).toISOString(), days * DAY_MS);
  const waiting = new Set(issues.filter(([, i]) => !DONE_STATUSES.includes(i.status ?? '') && i.ci_watch?.state === 'awaiting-ci').map(([, i]) => i.ci_watch!.pr));
  return {
    days,
    clearance: { merged_issues: merged.size, per_day, open, days_left: open === 0 ? 0 : per_day > 0 ? open / per_day : null },
    idle_budget: { target_pct: target ?? 100, mean_unused_pct: windows.length ? windows.reduce((n, w) => n + w.unused_pct, 0) / windows.length : null, windows },
    ci_wait: { median_minutes: wait.median_ms === null ? null : wait.median_ms / 60_000, pull_requests: wait.pull_requests, without_reading: wait.without_reading, waiting_now: waiting.size },
    rework: { rate: rounds.size ? reworked / rounds.size : null, reworked, pull_requests: rounds.size },
  };
}

/** Fix rounds after the first review, from a review or a red CI; null when the entry does not say. */
const roundsOf = (i: QueueIssue): number | null => i.rounds_to_lgtm ?? i.review_iteration ?? null;

const round = (n: number, digits = 1): string => String(Number(n.toFixed(digits)));

export function formatMetrics(repo: string, m: OptimizerMetrics): string {
  const { clearance: c, idle_budget: b, ci_wait: w, rework: r } = m;
  const last = b.windows.at(-1);
  return [
    `${repo}, last ${m.days} days`,
    `  Backlog clearance   ${c.merged_issues} issues merged (${round(c.per_day)} a day), ${c.open} open${c.days_left === null ? '' : `, ${round(c.days_left)} days left at this rate`}`,
    `  Budget left unused  ${b.mean_unused_pct === null || !last ? 'no weekly window ended with a reading' : `${round(b.mean_unused_pct)} points below the ${b.target_pct}% target on average over ${b.windows.length} window(s); last one read ${round(last.read_hours_before)} h before its reset`}`,
    `  CI wait             ${w.median_minutes === null ? 'no reading' : `median ${round(w.median_minutes)} min over ${w.pull_requests - w.without_reading} pull requests`}, ${w.waiting_now} waiting now`,
    `  Rework              ${r.rate === null ? 'no reading' : `${round(r.rate * 100, 0)}% (${r.reworked} of ${r.pull_requests} merged pull requests needed a fix round)`}`,
  ].join('\n');
}
