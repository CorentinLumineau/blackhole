import type { DecisionEvent } from './decision-events.ts';

// Where the capacity went: the decision log summed per initiative over the last days.

const DAY_MS = 86_400_000;
const LAST_DECISIONS = 3;
/** A worker that outlives this died unseen: its stamp was cleared by whoever closed the issue, so its time is unknown. */
const MAX_RUN_SECONDS = 12 * 3600;
const NONE = '(no initiative)';

export type InitiativeActivity = {
  /** null for work outside every initiative. */
  initiative_id: string | null;
  runs: number;
  /** Runs whose end nobody saw: counted in `runs`, not in `agent_seconds`. */
  runs_without_time: number;
  /** Summed over the runs, so two workers side by side count twice. */
  agent_seconds: number;
  merged_prs: number[];
  /** Pull requests closed unmerged. */
  failed_prs: number[];
  /** The newest first; an ended run or a pull request is counted above, not repeated here. */
  last_decisions: Array<Pick<DecisionEvent, 'ts' | 'action' | 'reason' | 'actor'>>;
};
export type ActivityReport = {
  days: number;
  since: string;
  /** The oldest line of the log: before it nothing was recorded, so a shorter log understates the window. null without a log. */
  log_starts: string | null;
  initiatives: InitiativeActivity[];
};

/** The window in days `raw` (`7d`) names, or null. */
export function windowDays(raw: string): number | null {
  const days = Number(/^([1-9]\d{0,3})d$/.exec(raw)?.[1]);
  return Number.isNaN(days) ? null : days;
}

/** The events of the last `days` days per initiative, the most agent time first. Pure. */
export function initiativeActivity(events: DecisionEvent[], days: number, now: Date): ActivityReport {
  const since = now.getTime() - days * DAY_MS;
  const times = events.map((e) => Date.parse(e.ts));
  const byId = new Map<string | null, InitiativeActivity>();
  // Clones that share a queue each log the end of the same worker: its first line counts.
  const ended = new Set<string>();
  const once = [...events].sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts)).filter(({ action, refs }) => {
    if (action !== 'run' || !refs.started) return true;
    const key = `${refs.started} ${refs.issues.join()}`;
    return !ended.has(key) && Boolean(ended.add(key));
  });
  const inWindow = once.filter((e) => Date.parse(e.ts) >= since && Date.parse(e.ts) <= now.getTime()).sort((a, b) => Date.parse(b.ts) - Date.parse(a.ts));
  for (const { ts, initiative_id, action, reason, actor, refs } of inWindow) {
    const row = byId.get(initiative_id) ?? { initiative_id, runs: 0, runs_without_time: 0, agent_seconds: 0, merged_prs: [], failed_prs: [], last_decisions: [] };
    byId.set(initiative_id, row);
    const prs = refs.pr === undefined ? null : action === 'merge' ? row.merged_prs : action === 'pr-closed' ? row.failed_prs : null;
    if (prs) {
      if (!prs.includes(refs.pr!)) prs.push(refs.pr!);
    } else if (action === 'run') {
      row.runs += 1;
      if (refs.seconds === undefined || refs.seconds > MAX_RUN_SECONDS) row.runs_without_time += 1;
      else row.agent_seconds += refs.seconds;
    } else if (row.last_decisions.length < LAST_DECISIONS) row.last_decisions.push({ ts, action, reason, actor });
  }
  const initiatives = [...byId.values()].sort((a, b) => b.agent_seconds - a.agent_seconds || b.runs - a.runs || (a.initiative_id ?? '').localeCompare(b.initiative_id ?? ''));
  return { days, since: new Date(since).toISOString(), log_starts: times.length ? new Date(Math.min(...times)).toISOString() : null, initiatives };
}

const duration = (seconds: number): string => {
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, '0')}`;
};

/** The report as aligned text: one row per initiative, its last decisions below it. */
export function renderActivity(report: ActivityReport): string {
  const head = `Last ${report.days} days, since ${report.since.slice(0, 10)} UTC`;
  if (!report.log_starts) return `${head}: no decision logged yet`;
  const short = report.log_starts > report.since ? ` (the log starts ${report.log_starts.slice(0, 10)})` : '';
  if (!report.initiatives.length) return `${head}${short}: no activity`;
  const rows = report.initiatives.map((i) => [i.initiative_id ?? NONE, ...(i.runs ? [String(i.runs), i.runs > i.runs_without_time ? duration(i.agent_seconds) : '?'] : ['-', '-']), String(i.merged_prs.length), String(i.failed_prs.length)]);
  const table = [['Initiative', 'Runs', 'Agent time', 'Merged PRs', 'Closed PRs'], ...rows];
  const widths = table[0].map((_, c) => Math.max(...table.map((r) => r[c].length)));
  const lines = table.map((r) => r.map((cell, c) => (c === 0 ? cell.padEnd(widths[c]) : cell.padStart(widths[c]))).join('  '));
  const [header, ...body] = lines;
  const unseen = report.initiatives.reduce((sum, i) => sum + i.runs_without_time, 0);
  const notes = [
    ...(report.initiatives.some((i) => !i.runs) ? ['-: no run logged. Only a worker whose queue entry carried a dispatch stamp counts.'] : []),
    ...(unseen ? [`Not in the agent time: ${unseen} run${unseen === 1 ? '' : 's'} whose end nobody saw (over ${MAX_RUN_SECONDS / 3600}h).`] : []),
  ];
  return [
    `${head}${short}`,
    '',
    header,
    ...body.flatMap((line, i) => [line, ...report.initiatives[i].last_decisions.map((d) => `  ${d.ts.slice(0, 16).replace('T', ' ')} ${d.action}: ${d.reason} [${d.actor}]`)]),
    ...(notes.length ? ['', ...notes] : []),
  ].join('\n');
}
