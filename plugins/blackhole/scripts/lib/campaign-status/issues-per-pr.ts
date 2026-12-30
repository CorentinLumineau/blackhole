import type { MergedPr } from './types.ts';

const DAY_MS = 24 * 60 * 60_000;
export const RATIO_WINDOW_DAYS = 7;
/** Issues closed per merged pull request that grouping aims for. */
export const RATIO_TARGET = 2;

/**
 * `cut_at`: the listing hit its limit, and holds every pull request opened since this time; null when it is whole. The forge
 * lists by opening, not by merge, so one opened earlier and merged since is missing from `prs`.
 */
export type MergedRead = { prs: MergedPr[]; cut_at: string | null };

export type RatioBucket = {
  merged_prs: number;
  issues: number;
  /** `issues / merged_prs`; null when nothing merged, never 0. */
  ratio: number | null;
  closing_none: number;
  closing_several: number;
};
export type IssuesPerPr = {
  target: number;
  /** The last `RATIO_WINDOW_DAYS` UTC days, today included; null when they were not read whole, with `not_read` naming why. */
  week: RatioBucket | null;
  not_read: string | null;
  /** Set when the listing was cut before the window: a pull request opened earlier is not in the count (`MergedRead`). */
  opened_since: string | null;
  /** The UTC days of the window on which something merged, oldest first; on a list cut inside the window, those that start after the cut. */
  days: Array<{ day: string } & RatioBucket>;
};

function bucketOf(prs: MergedPr[]): RatioBucket {
  const closes = prs.map((p) => p.closes ?? []);
  const issues = new Set(closes.flat()).size;
  return {
    merged_prs: prs.length,
    issues,
    ratio: prs.length ? issues / prs.length : null,
    closing_none: closes.filter((c) => c.length === 0).length,
    closing_several: closes.filter((c) => c.length > 1).length,
  };
}

/** Midnight UTC of the first day of the window. */
const windowStart = (now: number): number => (Math.floor(now / DAY_MS) - RATIO_WINDOW_DAYS + 1) * DAY_MS;

/** Whether a listing was cut after the window began, so the window is not whole in it. */
export const isCutInsideWindow = ({ cut_at }: Pick<MergedRead, 'cut_at'>, now: number): boolean => {
  if (cut_at === null) return false;
  const parsed = Date.parse(cut_at);
  return Number.isNaN(parsed) || parsed > windowStart(now);
};

export function issuesPerPr(read: MergedRead | null, now: number): IssuesPerPr {
  if (!read) return { target: RATIO_TARGET, week: null, not_read: 'merged pull requests not read', opened_since: null, days: [] };
  const cut = isCutInsideWindow(read, now);
  const from = cut ? Math.ceil(Date.parse(read.cut_at as string) / DAY_MS) * DAY_MS : windowStart(now);
  const merged = read.prs.filter((p) => Date.parse(p.mergedAt) >= from && Date.parse(p.mergedAt) <= now);
  const days = [...new Set(merged.map((p) => new Date(p.mergedAt).toISOString().slice(0, 10)))].sort();
  return {
    target: RATIO_TARGET,
    week: cut ? null : bucketOf(merged),
    not_read: cut ? `the list of pull requests reaches back to ${read.cut_at} only` : null,
    opened_since: read.cut_at,
    days: days.map((day) => ({ day, ...bucketOf(merged.filter((p) => new Date(p.mergedAt).toISOString().startsWith(day))) })),
  };
}

const ratioText = (ratio: number | null): string => (ratio === null ? 'n/a' : ratio.toFixed(2));

/** The page's one line: "0.94 (target 2): 167 issues in 178 merged pull requests, 11 close none, 0 close several". */
export function ratioLine(r: IssuesPerPr): string {
  if (!r.week) return `not read (${r.not_read})`;
  const { merged_prs, issues, ratio, closing_none, closing_several } = r.week;
  const cut = r.opened_since ? `; pull requests opened before ${r.opened_since.slice(0, 10)} not counted` : '';
  if (!merged_prs) return `nothing merged${cut}`;
  return `${ratioText(ratio)} (target ${r.target}): ${issues} issue${issues === 1 ? '' : 's'} in ${merged_prs} merged pull request${merged_prs === 1 ? '' : 's'}, ${closing_none} close none, ${closing_several} close several${cut}`;
}

/** One table for a repository: a row for each day, then the window when it was read whole. */
export function ratioTable(repo: string, r: IssuesPerPr): string {
  const row = (name: string, b: RatioBucket): string => `| ${name} | ${b.merged_prs} | ${b.issues} | ${ratioText(b.ratio)} | ${b.closing_none} | ${b.closing_several} |`;
  const lines = [`${repo}: ${ratioLine(r)}`];
  if (r.week || r.days.length) {
    lines.push('', '| Day (UTC) | Merged PRs | Issues closed | Ratio | Closing none | Closing several |', '|---|---|---|---|---|---|');
    lines.push(...r.days.map((d) => row(d.day, d)), ...(r.week ? [row(`${RATIO_WINDOW_DAYS} days`, r.week)] : []));
  }
  return lines.join('\n');
}
