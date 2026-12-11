import { describe, expect, test } from 'bun:test';
import { affinityScore, isFoldDelivery, PR_SIZING_BUDGETS, PR_SIZING_DEFAULTS, PR_SIZING_ENGINE_ACTIVE, readPrSizing, resolveEffectiveMode } from './pr-sizing.ts';

const withBlock = (block: unknown) => ({ wave_scheduling: { pr_sizing: block } });
const TAG = '\\[US-[A-Z]+-\\d+#\\d+\\]';

describe('readPrSizing + resolveEffectiveMode', () => {
  test('(a) an absent block declares issue mode and resolves to issue with no reasons', () => {
    for (const config of [{}, { wave_scheduling: {} }]) {
      expect(resolveEffectiveMode(readPrSizing(config))).toEqual({ declared: 'issue', effective: 'issue', reasons: [] });
    }
  });

  test('(b) an empty block declares milestone but resolves to issue, naming each unmet condition', () => {
    const result = resolveEffectiveMode(readPrSizing(withBlock({})));
    expect(result.declared).toBe('milestone');
    expect(result.effective).toBe('issue');
    expect(result.reasons).toEqual([
      'consumer_gate_ready is not true',
      'ac_tag_pattern is not set',
    ]);
  });

  test('(c) every config condition met resolves to milestone now the engine is active', () => {
    expect(PR_SIZING_ENGINE_ACTIVE).toBe(true);
    const result = resolveEffectiveMode(readPrSizing(withBlock({ consumer_gate_ready: true, ac_tag_pattern: TAG })));
    expect(result).toEqual({ declared: 'milestone', effective: 'milestone', reasons: [] });
  });

  test('an explicit issue mode stays issue whatever else is set', () => {
    const result = resolveEffectiveMode(readPrSizing(withBlock({ mode: 'issue', consumer_gate_ready: true, ac_tag_pattern: TAG })));
    expect(result).toEqual({ declared: 'issue', effective: 'issue', reasons: [] });
  });

  test('retired budget keys load and the fixed budgets win, whatever their value', () => {
    const retired = { max_loc: 1, max_files: 'many', max_issues: 0, max_criteria: 1, max_domains: 1, join_threshold: 1, mean_threshold: 1, weights: { epic: 55, q: 1 }, size_loc: { xs: 1 } };
    const sizing = readPrSizing(withBlock(retired));
    expect(sizing).toEqual({ ...PR_SIZING_DEFAULTS, mode: 'milestone' });
    for (const key of Object.keys(PR_SIZING_BUDGETS) as (keyof typeof PR_SIZING_BUDGETS)[]) expect(sizing[key]).toEqual(PR_SIZING_BUDGETS[key]);
  });

  test('(e) the defaults round-trip unchanged', () => {
    expect(readPrSizing(withBlock(PR_SIZING_DEFAULTS))).toEqual(PR_SIZING_DEFAULTS);
  });

  test('the batch keys default to false for an absent block, an empty block and a block without them', () => {
    for (const config of [{}, withBlock({}), withBlock({ max_loc: 100 })]) {
      const sizing = readPrSizing(config);
      expect(sizing.batch_verify).toBe(false);
      expect(sizing.batch_gate_allows).toBe(false);
    }
    expect(readPrSizing({})).toEqual({ ...PR_SIZING_DEFAULTS, mode: 'issue', batch_verify: false, batch_gate_allows: false });
  });

  test('the batch keys read back true when set', () => {
    const sizing = readPrSizing(withBlock({ batch_verify: true, batch_gate_allows: true }));
    expect(sizing.batch_verify).toBe(true);
    expect(sizing.batch_gate_allows).toBe(true);
  });

  test('gate_tiers and ac_tag_pattern accept null and a list of tiers', () => {
    expect(readPrSizing(withBlock({ gate_tiers: null, ac_tag_pattern: null })).gate_tiers).toBeNull();
    expect(readPrSizing(withBlock({ gate_tiers: ['unit', 'e2e'] })).gate_tiers).toEqual(['unit', 'e2e']);
  });

  test('fold_delivery defaults to false (bottom-up) and reads back true when enabled', () => {
    expect(readPrSizing({}).fold_delivery).toBe(false);
    expect(readPrSizing(withBlock({})).fold_delivery).toBe(false);
    expect(isFoldDelivery({})).toBe(false);
    expect(readPrSizing(withBlock({ mode: 'issue', fold_delivery: true })).fold_delivery).toBe(true);
    expect(isFoldDelivery(withBlock({ mode: 'issue', fold_delivery: true }))).toBe(true);
  });
});

describe('readPrSizing rejects a bad block with the full key path', () => {
  const cases: Array<[string, unknown, string]> = [
    ['an unknown pr_sizing key', { max_locc: 1 }, 'wave_scheduling.pr_sizing.max_locc: unknown key'],
    ['a pattern that does not compile', { ac_tag_pattern: '(' }, 'wave_scheduling.pr_sizing.ac_tag_pattern: not a valid regular expression'],
    ['a mode outside issue and milestone', { mode: 'both' }, 'wave_scheduling.pr_sizing.mode: expected "issue" or "milestone", got "both"'],
    ['a non-boolean gate flag', { consumer_gate_ready: 'yes' }, 'wave_scheduling.pr_sizing.consumer_gate_ready: expected a boolean, got "yes"'],
    ['a non-boolean batch_verify', { batch_verify: 'yes' }, 'wave_scheduling.pr_sizing.batch_verify: expected a boolean, got "yes"'],
    ['a non-boolean batch_gate_allows', { batch_gate_allows: 1 }, 'wave_scheduling.pr_sizing.batch_gate_allows: expected a boolean, got 1'],
    ['a non-boolean fold_delivery', { fold_delivery: 'yes' }, 'wave_scheduling.pr_sizing.fold_delivery: expected a boolean, got "yes"'],
    ['a non-object block', 'milestone', 'wave_scheduling.pr_sizing: expected an object, got "milestone"'],
  ];
  for (const [name, block, message] of cases) {
    test(name, () => {
      expect(() => readPrSizing(withBlock(block))).toThrow(message);
    });
  }
});

describe('affinityScore', () => {
  const w = PR_SIZING_DEFAULTS.weights;

  test('a shared epic and overlapping touch paths score epic + touch_paths', () => {
    const a = { epic_parent: 7, touch_paths: ['scripts/lib/a.ts'] };
    const b = { epic_parent: 7, touch_paths: ['scripts/lib/**'] };
    expect(affinityScore(a, b, w)).toBe(w.epic + w.touch_paths);
    expect(w.epic + w.touch_paths).toBe(70);
  });

  test('unrelated entries score 0, and absent fields never match each other', () => {
    expect(affinityScore({ epic_parent: 1, milestone: 'A', touch_paths: ['x/a'] }, { epic_parent: 2, milestone: 'B', touch_paths: ['y/b'] }, w)).toBe(0);
    expect(affinityScore({}, {}, w)).toBe(0);
    expect(affinityScore({ epic_parent: null, milestone: null }, { epic_parent: null, milestone: null }, w)).toBe(0);
  });

  test('plan id, forge milestone, area label and task type add their weights; root_cause adds none', () => {
    const a = { milestone_plan_id: 'p', milestone: 'M', labels: ['area:ci', 'bug'], route: { task_type: 'bugfix' } } as never;
    const b = { milestone_plan_id: 'p', milestone: 'M', labels: ['area:ci'], route: { task_type: 'bugfix' } } as never;
    expect(affinityScore(a, b, w)).toBe(w.milestone_plan + w.forge_milestone + w.area_label + w.task_type);
    expect(affinityScore(a, b, { ...w, root_cause: 999 })).toBe(w.milestone_plan + w.forge_milestone + w.area_label + w.task_type + 0);
  });

  test('depends_on counts in either direction when the issue numbers are given', () => {
    expect(affinityScore({ depends_on: [2] }, {}, w, [1, 2])).toBe(w.depends_on);
    expect(affinityScore({}, { depends_on: [1] }, w, [1, 2])).toBe(w.depends_on);
    expect(affinityScore({ depends_on: [2] }, {}, w)).toBe(0);
    expect(affinityScore({ depends_on: [9] }, {}, w, [1, 2])).toBe(0);
  });
});
