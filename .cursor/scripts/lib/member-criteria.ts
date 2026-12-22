import type { AC_VERDICTS } from './worker-json/constants.ts';

// Per-member acceptance-criteria audit for a batch PR (`Closes #a, #b`). A batch PR must carry a
// reviewer verdict for every member before it can reach LGTM; the audit is inert below two
// members, so a single-issue PR behaves exactly as it always did. Pure: no I/O, no process access.

export type CriterionRow = {
  issue: number;
  criterion: string;
  check?: string;
  result?: string;
  verdict: (typeof AC_VERDICTS)[number];
};

export type CriteriaGap = {
  issue: number;
  reason: 'no-verdicts' | 'missing-criterion' | 'unmet';
  criterion?: string;
};

// Same "next `## ` line or EOF" boundary rule as content-gates.check.ts's parseSectionLineCounts,
// simplified to a single heading returning section text.
export const extractSection = (content: string, heading: string): string => {
  const lines = content.split(/\r?\n/);
  const start = lines.findIndex((l) => l === `## ${heading}`);
  if (start === -1) return '';
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^## /.test(lines[i])) {
      end = i;
      break;
    }
  }
  return lines.slice(start, end).join('\n');
};

const MEMBER_HEADING = /^###\s+#(\d+)\s*$/;
const CRITERION_BULLET = /^\s*[-*]\s+(AC\d+)\s*:/;
// A group plan's `## Issues` numbers criteria `#N.k`; the reviewer audit knows them as `AC<k>`.
const ISSUES_CRITERION_BULLET = /^\s*[-*]\s+#\d+\.(\d+)\s*:/;

/**
 * Criterion ids a group plan lists per member: `## Issues` first (`### #N` blocks of `- #N.k: ...`
 * bullets, id `AC<k>`), else the older `## Member Criteria` (`- AC<k>: ...` bullets). `null` when
 * the plan has neither section.
 */
export function parseMemberCriteria(planText: string): Record<number, string[]> | null {
  const issues = extractSection(planText, 'Issues');
  const section = issues !== '' ? issues : extractSection(planText, 'Member Criteria');
  if (section === '') return null;
  const bulletPattern = issues !== '' ? ISSUES_CRITERION_BULLET : CRITERION_BULLET;
  const byMember: Record<number, string[]> = {};
  let current: number | null = null;
  for (const line of section.split('\n').slice(1)) {
    const heading = MEMBER_HEADING.exec(line);
    if (heading) {
      current = Number(heading[1]);
      byMember[current] = [];
      continue;
    }
    const bullet = bulletPattern.exec(line);
    if (bullet && current !== null) byMember[current].push(issues !== '' ? `AC${bullet[1]}` : bullet[1]);
  }
  return byMember;
}

// A reviewer row names its criterion as `AC1` or `AC1: text`; `AC1` must not match `AC10`.
const rowMatches = (row: CriterionRow, id: string): boolean =>
  new RegExp(`^${id}(?!\\d)`, 'i').test(row.criterion.trim());

/**
 * Gaps between the members of a batch PR and the reviewer's `criteria[]`: a member with no row at
 * all, a plan-listed criterion with no row, or a row whose verdict is FAIL. Fewer than two
 * distinct members -> no audit, no gaps. A row naming an issue outside `members` is ignored.
 */
export function auditMemberCriteria(input: {
  members: number[];
  criteria: CriterionRow[];
  expected?: Record<number, string[]> | null;
}): CriteriaGap[] {
  const members = [...new Set(input.members)];
  if (members.length < 2) return [];
  const gaps: CriteriaGap[] = [];
  for (const issue of members) {
    const rows = input.criteria.filter((r) => r.issue === issue);
    if (rows.length === 0) {
      gaps.push({ issue, reason: 'no-verdicts' });
      continue;
    }
    for (const id of input.expected?.[issue] ?? []) {
      if (!rows.some((r) => rowMatches(r, id))) gaps.push({ issue, reason: 'missing-criterion', criterion: id });
    }
    for (const row of rows) {
      if (row.verdict === 'FAIL') gaps.push({ issue, reason: 'unmet', criterion: row.criterion });
    }
  }
  return gaps;
}
