import type { QueueIssue } from './campaign-status/types.ts';
import { affinityScore, type PrSizing } from './pr-sizing.ts';
import { unitLoc } from './unit-size.ts';

// Pure grouping of related issues into one LLM-sized unit (`wave_scheduling.pr_sizing`). Candidates are
// taken in ascending issue order and joined greedily (single link): a candidate joins the group it is
// most related to when that pair reaches `join_threshold`, the would-be group's mean pairwise score
// reaches `mean_threshold`, and the group stays inside `max_issues`, `max_criteria`, `max_loc` and
// `max_domains`. An issue with no parsed acceptance criteria is never grouped.

export type ProposedGroup = { lead: number; members: number[]; score: number };

type Issues = Record<string, QueueIssue>;

const domains = (issues: Issues, members: number[]): number =>
  new Set(members.flatMap((n) => (issues[String(n)]?.touch_paths ?? []).map((p) => p.replace(/^\//, '').split('/')[0]).filter((d) => d !== 'documentation'))).size;

const criteria = (issues: Issues, members: number[]): number => members.reduce((n, m) => n + (issues[String(m)]?.ac_count ?? 0), 0);

const pair = (issues: Issues, a: number, b: number, sizing: PrSizing): number => affinityScore(issues[String(a)], issues[String(b)], sizing.weights, [a, b]);

const meanPairwise = (issues: Issues, members: number[], sizing: PrSizing): number => {
  let sum = 0;
  let count = 0;
  for (let i = 0; i < members.length; i++) {
    for (let j = i + 1; j < members.length; j++) {
      sum += pair(issues, members[i], members[j], sizing);
      count++;
    }
  }
  return count === 0 ? 0 : sum / count;
};

const fits = (issues: Issues, members: number[], sizing: PrSizing): boolean =>
  members.length <= sizing.max_issues &&
  criteria(issues, members) <= sizing.max_criteria &&
  unitLoc(members.map((issue) => ({ issue, size: issues[String(issue)]?.size })), sizing).loc <= sizing.max_loc &&
  domains(issues, members) <= sizing.max_domains;

/** Every candidate lands in exactly one group, lead = lowest member; a lone issue is a group of one with score 0. Groups come back ordered by lead. */
export function proposeGroups(issues: Issues, sizing: PrSizing, candidates: number[]): ProposedGroup[] {
  const groups: Array<{ members: number[]; score: number }> = [];
  for (const n of [...candidates].sort((a, b) => a - b)) {
    let best: { group: (typeof groups)[number]; link: number } | null = null;
    if ((issues[String(n)]?.ac_count ?? 0) > 0) {
      for (const group of groups) {
        if (group.members.some((m) => (issues[String(m)]?.ac_count ?? 0) === 0)) continue;
        const link = Math.max(...group.members.map((m) => pair(issues, m, n, sizing)));
        const members = [...group.members, n];
        if (link < sizing.join_threshold || meanPairwise(issues, members, sizing) < sizing.mean_threshold || !fits(issues, members, sizing)) continue;
        if (!best || link > best.link) best = { group, link };
      }
    }
    if (best) {
      best.group.members.push(n);
      best.group.score = Math.max(best.group.score, best.link);
    } else {
      groups.push({ members: [n], score: 0 });
    }
  }
  return groups.map((g) => ({ lead: g.members[0], members: g.members, score: g.score }));
}
