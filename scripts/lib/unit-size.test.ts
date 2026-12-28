import { describe, expect, test } from 'bun:test';
import { PR_SIZING_DEFAULTS } from './pr-sizing.ts';
import {
  bareSize,
  checkUnitSize,
  countTasks,
  domainsOf,
  measurePlan,
  planOverruns,
  splitTaskBreakdownBullets,
  unitLoc,
  type SizedMember,
  type SizedUnit,
} from './unit-size.ts';

const sizing = PR_SIZING_DEFAULTS;
const members = (n: number, size: string, ac_count?: number): SizedMember[] => Array.from({ length: n }, (_, i) => ({ issue: i + 1, size, ac_count }));
const unit = (over: Partial<SizedUnit> = {}): SizedUnit => ({ key: 'r#1', step: 'implement', members: members(3, 'size:l'), ...over });
const budgets = (u: SizedUnit) => checkUnitSize(u, sizing).map((r) => r.budget);

test.each<[string | null | undefined, string]>([['size:M', 'm'], ['XL', 'xl'], ['Size:s', 's'], [null, ''], [undefined, '']])('bareSize(%p) is %p', (label, bare) => {
  expect(bareSize(label)).toBe(bare);
});

describe('checkUnitSize pre-plan proxies', () => {
  test('three size:l members sum past max_loc at implement', () => {
    const [r] = checkUnitSize(unit(), sizing);
    expect(r).toMatchObject({ unit: 'r#1', budget: 'max_loc', actual: 3 * sizing.size_loc.l, limit: sizing.max_loc });
    expect(r.detail).toContain('max_loc');
  });

  test('the same unit is allowed at router and plan, and at any other step', () => {
    for (const step of ['router', 'plan', 'review', 'fix-round']) expect(checkUnitSize(unit({ step }), sizing)).toEqual([]);
  });

  test('more members than max_issues is refused', () => {
    const r = checkUnitSize(unit({ members: members(sizing.max_issues + 1, 'xs') }), sizing);
    expect(r).toEqual([expect.objectContaining({ budget: 'max_issues', actual: sizing.max_issues + 1, limit: sizing.max_issues })]);
  });

  test('summed ac_count past max_criteria is refused', () => {
    const u = unit({ members: [{ issue: 1, size: 'xs', ac_count: 8 }, { issue: 2, size: 'xs', ac_count: 6 }] });
    expect(checkUnitSize(u, sizing)).toEqual([expect.objectContaining({ budget: 'max_criteria', actual: 14, limit: sizing.max_criteria })]);
  });

  test('a singleton is not refused on its size label or ac_count alone', () => {
    expect(checkUnitSize(unit({ members: [{ issue: 1, size: 'size:xl', ac_count: 20 }] }), sizing)).toEqual([]);
  });

  test('every limit passes at equality', () => {
    const exact = unit({
      members: [{ issue: 1, size: 'l', ac_count: sizing.max_criteria }, { issue: 2, size: 'xs', ac_count: 0 }],
      plan: { files: sizing.max_files, domains: sizing.max_domains, tasks: sizing.max_criteria },
    });
    const atLoc = { ...sizing, max_loc: sizing.size_loc.l + sizing.size_loc.xs };
    expect(checkUnitSize(exact, atLoc)).toEqual([]);
    expect(checkUnitSize({ ...exact, members: members(sizing.max_issues, 'xs') }, sizing)).toEqual([]);
  });

  test('missing or unknown labels add 0 LOC and are named, never refusing alone', () => {
    const u = unit({ members: [{ issue: 7 }, { issue: 8, size: 'size:huge' }] });
    expect(unitLoc(u.members, sizing)).toEqual({ loc: 0, unsized: [7, 8] });
    expect(checkUnitSize(u, sizing)).toEqual([]);
    const over = checkUnitSize(unit({ members: [{ issue: 7 }, ...members(2, 'xl')] }), sizing);
    expect(over[0].detail).toContain('#7');
  });

  test('size:xl and xl spell the same size', () => {
    expect(unitLoc([{ issue: 1, size: 'size:xl' }], sizing).loc).toBe(sizing.size_loc.xl);
    expect(unitLoc([{ issue: 1, size: 'xl' }], sizing).loc).toBe(sizing.size_loc.xl);
  });
});

describe('checkUnitSize post-plan measures', () => {
  const wide = { files: 13, domains: 4, tasks: 13 };

  test('one issue is never refused, whatever its plan measures', () => {
    expect(budgets(unit({ members: [{ issue: 1, size: 'xl', ac_count: 99 }], plan: { files: 99, domains: 9, tasks: 99 } }))).toEqual([]);
  });

  test('a group with a plan past files, domains and tasks is refused on all three', () => {
    expect(budgets(unit({ members: members(2, 'xs'), plan: wide }))).toEqual(['max_files', 'max_domains', 'max_criteria']);
  });

  test('planOverruns names what a plan exceeds, for one issue too', () => {
    expect(planOverruns(wide, sizing).map((o) => [o.budget, o.actual])).toEqual([['max_files', 13], ['max_domains', 4], ['max_criteria', 13]]);
    expect(planOverruns({ files: 12, domains: 3, tasks: 12 }, sizing)).toEqual([]);
  });

  test('a plan within budget passes', () => {
    expect(budgets(unit({ members: members(2, 'xs'), plan: { files: 12, domains: 3, tasks: 12 } }))).toEqual([]);
  });

  test('a non-implement unit is not measured', () => {
    expect(budgets(unit({ step: 'plan', members: members(2, 'xs'), plan: { files: 99, domains: 1, tasks: 1 } }))).toEqual([]);
  });
});

describe('measurePlan and countTasks', () => {
  test('counts backtick paths and distinct first segments, documentation excluded', () => {
    const section = '- `scripts/a.ts`\n- `/src/b.md`\n- `documentation/c.md`\n\nplus all generated dist trees';
    expect(measurePlan(section, 5)).toEqual({ files: 3, domains: 2, tasks: 5 });
  });

  test('an excluded path is neither a file nor a domain', () => {
    expect(measurePlan('- `scripts/a.ts`\n\nNot touched: `src/b.md`, `.github/workflows/verify.yml`', 1)).toEqual({ files: 1, domains: 1, tasks: 1 });
  });

  test('counts checkbox and numbered tasks of the Task Breakdown only', () => {
    const plan = '## Task Breakdown\n- [ ] **T0** a\n- [x] **T1** b\n3. c\n\n## Sprint Contract\n- [ ] not a task';
    expect(countTasks(plan)).toBe(3);
    expect(countTasks('## Objective\nx')).toBe(0);
  });

  test('falls back to the numbered Task Steps of a Quick Track plan when Task Breakdown is absent', () => {
    const quick = '## Task Steps\n1. edit a\n2. edit b\n3. test\n\n## Sprint Contract\n1. not a task';
    expect(countTasks(quick)).toBe(3);
    expect(countTasks(`## Task Breakdown\n- [ ] one\n\n${quick}`)).toBe(1);
  });
});

describe('domainsOf', () => {
  test('collapses paths to distinct top-level directories, ignoring a leading slash', () => {
    expect([...domainsOf(['scripts/a.ts', '/scripts/lib/b.ts', 'src/x.md', 'README.md'])].sort()).toEqual(['README.md', 'scripts', 'src']);
  });

  test('documentation is no domain and no paths gives none', () => {
    expect(domainsOf(['documentation/plans/p.md', '/documentation/x.md']).size).toBe(0);
    expect(domainsOf([]).size).toBe(0);
  });
});

describe('splitTaskBreakdownBullets', () => {
  test('splits a Task Breakdown section into per-task label/text pairs', () => {
    const section = [
      '## Task Breakdown',
      '1. **First task** — do the first thing.',
      '2. **Second task** — do the second thing.',
    ].join('\n');
    const tasks = splitTaskBreakdownBullets(section);
    expect(tasks.map((t) => t.label)).toEqual(['First task', 'Second task']);
    expect(tasks[0].text).toContain('do the first thing');
    expect(tasks[0].text).not.toContain('Second task');
  });

  test('reads the checkbox tasks of the plan template, labelled or not', () => {
    const tasks = splitTaskBreakdownBullets('- [ ] **First task** — do it.\n  - a detail\n- [x] Second task — done.\n');
    expect(tasks.map((t) => t.label)).toEqual(['First task', 'Second task']);
    expect(tasks[0].text).toContain('a detail');
  });

  test('prose after the last task is not part of it', () => {
    const [task] = splitTaskBreakdownBullets('1. **Only task** — do it.\n\n   Still the task.\n\nNever bump `X_COUNT` from `89` to `90`.\n');
    expect(task.text).toContain('Still the task.');
    expect(task.text).not.toContain('Never bump');
  });

  test('a section with no tasks returns []', () => {
    expect(splitTaskBreakdownBullets('## Task Breakdown\nno tasks here\n')).toEqual([]);
  });
});
