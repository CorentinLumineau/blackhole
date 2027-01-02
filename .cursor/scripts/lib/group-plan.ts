import { extractSection } from './member-criteria.ts';
import type { PrSizing } from './pr-sizing.ts';
import { declaredTouchPaths } from './plan-touch-path-ssot-pairs.ts';
import { mayTouch } from './stack-parent.ts';
import { isTestFile } from './test-path.ts';
import { measurePlan } from './unit-size.ts';

// A group plan (one PR closing several issues) lists every member under `## Issues`, one `### #N`
// block per member, each criterion numbered `#N.k` with the test that proves it, and the planner's
// hand-written size under `## Group Size`. Pure: no I/O, no process access.

export type GroupFindingCode =
  | 'missing-member'
  | 'extra-member'
  | 'no-criteria'
  | 'unmapped-criterion'
  | 'bad-criterion-id'
  | 'size-missing'
  | 'size-mismatch'
  | 'over-budget'
  | 'solo-path'
  | 'solo-label';

export type GroupFinding = { code: GroupFindingCode; message: string };

export type GroupCriterion = { member: number; index: number; text: string; test: string | null };

export type GroupBlock = { member: number; criteria: GroupCriterion[] };

const MEMBER_HEADING = /^###\s+#(\d+)\s*$/;
const CRITERION_LINE = /^\s*[-*]\s+#(\d+)\.(\d+):\s*(.*)$/;
const TEST_CELL = /\s-\s+test:\s*(.*)$/;
const E2E_SCENARIO = /(^|\/)e2e\//;

// The test cell must name a path in backticks (`<file>[::<test name>]`), so `test: tbd` fails.
const testOf = (rest: string): string | null => {
  const cell = TEST_CELL.exec(rest);
  if (!cell) return null;
  const quoted = /`([^`]+)`/.exec(cell[1]);
  const target = quoted?.[1].split('::')[0].trim() ?? '';
  return isTestFile(target) || E2E_SCENARIO.test(target) ? quoted![1].trim() : null;
};

export function parseIssuesSection(planText: string): GroupBlock[] {
  const section = extractSection(planText, 'Issues');
  const blocks: GroupBlock[] = [];
  let current: GroupBlock | null = null;
  for (const line of section.split('\n').slice(1)) {
    const heading = MEMBER_HEADING.exec(line);
    if (heading) {
      current = { member: Number(heading[1]), criteria: [] };
      blocks.push(current);
      continue;
    }
    const criterion = CRITERION_LINE.exec(line);
    if (criterion && current) {
      const rest = criterion[3];
      current.criteria.push({
        member: Number(criterion[1]),
        index: Number(criterion[2]),
        text: rest.replace(TEST_CELL, '').trim(),
        test: testOf(rest),
      });
    }
  }
  return blocks;
}

export type GroupSizeKey = 'loc' | 'files' | 'domains';

const SIZE_KEYS: GroupSizeKey[] = ['loc', 'files', 'domains'];

// Hand-written figures only; `issues` and `criteria` are counted from `## Issues`.
export function parseGroupSize(planText: string): Partial<Record<GroupSizeKey, number>> {
  const sizes: Partial<Record<GroupSizeKey, number>> = {};
  for (const line of extractSection(planText, 'Group Size').split('\n').slice(1)) {
    const bullet = /^\s*[-*]\s+(loc|files|domains):\s*(\d+)\s*$/.exec(line);
    if (bullet) sizes[bullet[1] as GroupSizeKey] = Number(bullet[2]);
  }
  return sizes;
}

const BUDGET_KEYS = {
  loc: 'max_loc',
  files: 'max_files',
  domains: 'max_domains',
  issues: 'max_issues',
  criteria: 'max_criteria',
} as const;

const tag = (n: number): string => `#${n}`;

/** `labels` are the queue labels of the members; without them `solo_labels` is not checked. */
export function checkGroupPlan(input: { planText: string; members: number[]; sizing: PrSizing; labels?: ReadonlyMap<number, readonly string[]> }): GroupFinding[] {
  const findings: GroupFinding[] = [];
  const add = (code: GroupFindingCode, message: string) => findings.push({ code, message });
  const members = [...new Set(input.members)];
  const blocks = parseIssuesSection(input.planText);

  for (const member of members) {
    const label = input.labels?.get(member)?.find((l) => input.sizing.solo_labels.includes(l));
    if (label !== undefined) add('solo-label', `${tag(member)} carries the label "${label}" of solo_labels: it needs a pull request of its own, so return this finding instead of changing the plan`);
  }

  for (const member of members) {
    if (!blocks.some((b) => b.member === member)) {
      add('missing-member', `issue ${tag(member)} is a group member but has no ### ${tag(member)} block`);
    }
  }
  const seen = new Set<number>();
  for (const block of blocks) {
    if (seen.has(block.member)) {
      add('extra-member', `duplicate ### ${tag(block.member)} block`);
      continue;
    }
    seen.add(block.member);
    if (!members.includes(block.member)) {
      add('extra-member', `### ${tag(block.member)} is not a member of this group`);
    }
    if (block.criteria.length === 0) add('no-criteria', `${tag(block.member)} lists no criteria`);
    block.criteria.forEach((c, position) => {
      const id = `#${c.member}.${c.index}`;
      if (c.member !== block.member || c.index !== position + 1) {
        add('bad-criterion-id', `${id} under ### ${tag(block.member)} must be #${block.member}.${position + 1}`);
      }
      if (c.test === null) add('unmapped-criterion', `${id} has no test (expected: test: \`<file>[::<test name>]\`)`);
    });
  }

  const written = parseGroupSize(input.planText);
  const figures: Record<keyof typeof BUDGET_KEYS, number | undefined> = {
    loc: written.loc,
    files: written.files,
    domains: written.domains,
    issues: seen.size,
    criteria: blocks.reduce((sum, b) => sum + b.criteria.length, 0),
  };
  for (const key of SIZE_KEYS) {
    if (written[key] === undefined) add('size-missing', `## Group Size has no ${key}`);
  }
  // A plan that lists its Touch-Paths is measured the way the spawn gate measures it; the hand-written
  // figures must agree. A plan with no Touch-Paths section has nothing to measure against.
  const touchPaths = extractSection(input.planText, 'Touch-Paths');
  if (touchPaths !== '') {
    const measured = measurePlan(touchPaths, 0);
    for (const key of ['files', 'domains'] as const) {
      if (written[key] !== undefined && written[key] !== measured[key]) {
        add('size-mismatch', `## Group Size ${key} ${written[key]} differs from ${key} ${measured[key]} measured on the plan's Touch-Paths`);
      }
    }
    // The grouping saw the paths the issues name; the plan is the first to say what the work really touches.
    for (const declared of declaredTouchPaths(touchPaths)) {
      const zone = input.sizing.solo_paths.find((g) => mayTouch(declared, g));
      if (zone !== undefined) add('solo-path', `${declared} may reach the protected ${zone}: this work needs a pull request of its own`);
    }
  }
  for (const key of Object.keys(BUDGET_KEYS) as (keyof typeof BUDGET_KEYS)[]) {
    const value = figures[key];
    const budgetKey = BUDGET_KEYS[key];
    const budget = input.sizing[budgetKey];
    if (value !== undefined && value > budget) {
      add('over-budget', `${key} ${value} exceeds ${budget} (${budgetKey})`);
    }
  }
  return findings;
}
