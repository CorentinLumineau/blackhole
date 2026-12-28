import { extractSection } from './member-criteria.ts';
import { declaredTouchPaths } from './plan-touch-path-ssot-pairs.ts';
import type { PrSizing } from './pr-sizing.ts';

// R6 of the spawn gate: an oversized unit of two or more issues is refused at the implement step and allowed
// at router or plan. One issue is never refused: size alone never splits a single concern, so the overrun of
// its plan is an advisory at plan time (`planOverruns`). A group is judged on proxies (size-label LOC, stored
// `ac_count`) and, once a plan exists, on the measured plan figures (files, domains, tasks) too.
// Unknown inputs never refuse: an unlabelled member adds 0 LOC and is named in the refusal detail.

export type SizedMember = { issue: number; size?: string | null; ac_count?: number };
export type PlanMeasure = { files: number; domains: number; tasks: number };
export type SizedUnit = { key: string; step: string; members: SizedMember[]; plan?: PlanMeasure };
export type SizeBudget = 'max_loc' | 'max_issues' | 'max_criteria' | 'max_domains' | 'max_files';
export type OversizeRefusal = { unit: string; budget: SizeBudget; actual: number; limit: number; detail: string };

/** The bare size label in lower case: queue.json stores `xs`, a size label carries `size:xs`. */
export const bareSize = (size: string | null | undefined): string => (size ?? '').toLowerCase().replace(/^size:/, '');

const label = (size: string | null | undefined, sizing: PrSizing): keyof PrSizing['size_loc'] | null => {
  const bare = bareSize(size);
  return Object.hasOwn(sizing.size_loc, bare) ? (bare as keyof PrSizing['size_loc']) : null;
};

/** Sum of `size_loc[label]` over the members; `unsized` lists members whose label is absent or unknown. */
export function unitLoc(members: SizedMember[], sizing: PrSizing): { loc: number; unsized: number[] } {
  let loc = 0;
  const unsized: number[] = [];
  for (const m of members) {
    const l = label(m.size, sizing);
    if (l === null) unsized.push(m.issue);
    else loc += sizing.size_loc[l];
  }
  return { loc, unsized };
}

/** Distinct top-level directories of `paths` (a leading `/` ignored). Docs ride with the code, so `documentation/` is no domain. */
export const domainsOf = (paths: string[]): Set<string> =>
  new Set(paths.map((p) => p.replace(/^\//, '').split('/')[0]).filter((d) => d !== 'documentation'));

/** Measures from the plan's `## Touch-Paths` section text and its task count. */
export function measurePlan(touchPathsSection: string, taskCount: number): PlanMeasure {
  const paths = declaredTouchPaths(touchPathsSection).map((p) => p.replace(/^\//, ''));
  return { files: paths.length, domains: domainsOf(paths).size, tasks: taskCount };
}

/** One task of a plan's task section, at the start of a line: a checkbox (the template's form) or a number. */
const TASK_ITEM = /^(?:- \[[ xX]\]|\d+\.)\s+/gm;

/** Each task with its label (the bold lead, else the words before the first dash) and its text, up to the next task or an unindented paragraph. */
export const splitTaskBreakdownBullets = (section: string): Array<{ label: string; text: string }> => {
  const starts = [...section.matchAll(TASK_ITEM)];
  return starts.map((m, i) => {
    const text = section.slice(m.index!, starts[i + 1]?.index ?? section.length).split(/\n\s*\n(?=\S)/)[0]!;
    const line = text.slice(m[0].length).split('\n')[0]!;
    return { label: /^\*\*(.+?)\*\*/.exec(line)?.[1] ?? line.split(' — ')[0]!.trim(), text };
  });
};

/** Checkbox or numbered items of the plan's `## Task Breakdown`, or of `## Task Steps` (Quick Track) when that section is absent; each carries at least one acceptance criterion. */
export const countTasks = (planText: string): number => {
  const items = (section: string): number => splitTaskBreakdownBullets(extractSection(planText, section)).length;
  return extractSection(planText, 'Task Breakdown') ? items('Task Breakdown') : items('Task Steps');
};

/** The budgets a measured plan exceeds, whatever the number of its issues; plan tasks count against `max_criteria`. */
export const planOverruns = (plan: PlanMeasure, sizing: PrSizing): Array<{ budget: SizeBudget; actual: number; what: string }> =>
  [
    { budget: 'max_files' as const, actual: plan.files, what: 'plan files' },
    { budget: 'max_domains' as const, actual: plan.domains, what: 'plan domains' },
    { budget: 'max_criteria' as const, actual: plan.tasks, what: 'plan tasks' },
  ].filter(({ budget, actual }) => actual > sizing[budget]);

/** [] unless `unit.step === 'implement'` and the unit has two or more members. */
export function checkUnitSize(unit: SizedUnit, sizing: PrSizing): OversizeRefusal[] {
  if (unit.step !== 'implement' || unit.members.length < 2) return [];
  const out: OversizeRefusal[] = [];
  const { loc, unsized } = unitLoc(unit.members, sizing);
  const gap = unsized.length ? ` (unsized: ${unsized.map((n) => `#${n}`).join(', ')})` : '';
  const over = (budget: SizeBudget, actual: number, what: string) => {
    const limit = sizing[budget];
    if (actual > limit) {
      out.push({
        unit: unit.key,
        budget,
        actual,
        limit,
        detail: `${unit.key}: ${what} ${actual} exceeds ${budget} ${limit}${gap}; split the unit or re-size the labels`,
      });
    }
  };
  over('max_issues', unit.members.length, 'members');
  over('max_loc', loc, 'summed size-label LOC');
  over('max_criteria', unit.members.reduce((n, m) => n + (m.ac_count ?? 0), 0), 'summed acceptance criteria');
  if (unit.plan) for (const { budget, actual, what } of planOverruns(unit.plan, sizing)) over(budget, actual, what);
  return out;
}
