import { describe, expect, test } from 'bun:test';
import { affinityScore, MILESTONE_BUDGETS, PR_SIZING_BUDGETS, PR_SIZING_DEFAULTS, PR_SIZING_ENGINE_ACTIVE, PR_SIZING_HARD_CEILINGS, readPrSizing, resolveEffectiveMode, sizingForInitiative, sizingForIssue } from './pr-sizing.ts';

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

  test('solo_paths defaults to none and reads back a list of globs', () => {
    expect(readPrSizing(withBlock({})).solo_paths).toEqual([]);
    expect(readPrSizing(withBlock({ solo_paths: ['db/**', '**/secrets/*'] })).solo_paths).toEqual(['db/**', '**/secrets/*']);
  });

  test('solo_labels defaults to none and reads back a list of label names', () => {
    expect(readPrSizing(withBlock({})).solo_labels).toEqual([]);
    expect(readPrSizing(withBlock({ solo_labels: ['security', 'needs care'] })).solo_labels).toEqual(['security', 'needs care']);
  });

  test('topic_issues defaults to null, which also turns it off, and reads back 2 up to the ceiling', () => {
    expect(readPrSizing(withBlock({})).topic_issues).toBeNull();
    expect(readPrSizing(withBlock({ topic_issues: null })).topic_issues).toBeNull();
    expect(readPrSizing(withBlock({ topic_issues: 2 })).topic_issues).toBe(2);
    expect(readPrSizing(withBlock({ topic_issues: PR_SIZING_HARD_CEILINGS.max_issues })).topic_issues).toBe(PR_SIZING_HARD_CEILINGS.max_issues);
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
    ['solo_paths that is no list', { solo_paths: 'db/**' }, 'wave_scheduling.pr_sizing.solo_paths: expected an array of globs relative to the repository root, got "db/**"'],
    ...['/db/**', './db/**', '../db/**', '!db/**', '', ' ', ' db/**', 'db/** ', 'db\\**'].map((glob): [string, unknown, string] => [`the solo_paths glob "${glob}", which matches no path`, { solo_paths: [glob] }, 'wave_scheduling.pr_sizing.solo_paths: expected an array of globs']),
    ['solo_labels that is no list', { solo_labels: 'security' }, 'wave_scheduling.pr_sizing.solo_labels: expected an array of label names, got "security"'],
    ...['', ' security', 'security '].map((label): [string, unknown, string] => [`the solo label "${label}", which no issue carries`, { solo_labels: [label] }, 'wave_scheduling.pr_sizing.solo_labels: expected an array of label names']),
    ...[1, 21, 2.5, '4', true].map((value): [string, unknown, string] => [`topic_issues ${JSON.stringify(value)}`, { topic_issues: value }, 'wave_scheduling.pr_sizing.topic_issues: expected an integer from 2 to 20 or null']),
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

describe('per-initiative budget overrides', () => {
  const init = (id: string, entry: unknown) => withBlock({ initiatives: { [id]: entry } });
  const P = 'wave_scheduling.pr_sizing.initiatives';

  test('valid overrides parse and apply to that initiative only', () => {
    const sizing = readPrSizing(init('x', { max_files: 20, max_loc: 900 }));
    expect(sizingForInitiative(sizing, 'x')).toMatchObject({ max_files: 20, max_loc: 900, ...MILESTONE_BUDGETS });
    expect(sizingForInitiative(sizing, 'other').max_files).toBe(PR_SIZING_BUDGETS.max_files);
  });

  test('a value equal to its ceiling passes and ceiling+1 throws with the exact key path', () => {
    const at = readPrSizing(init('x', { max_loc: 1200, max_files: 24, max_issues: 20 }));
    expect(sizingForInitiative(at, 'x')).toMatchObject(PR_SIZING_HARD_CEILINGS);
    expect(() => readPrSizing(init('x', { max_files: 25 }))).toThrow(`${P}.x.max_files: exceeds hard ceiling 24, got 25`);
    expect(() => readPrSizing(init('x', { max_loc: 1201 }))).toThrow(`${P}.x.max_loc: exceeds hard ceiling 1200, got 1201`);
    expect(() => readPrSizing(init('x', { max_issues: 21 }))).toThrow(`${P}.x.max_issues: exceeds hard ceiling 20, got 21`);
  });

  test('0, a negative, a fraction and a string throw with the exact key path', () => {
    for (const bad of [0, -1, 1.5, '9']) {
      expect(() => readPrSizing(init('x', { max_files: bad }))).toThrow(`${P}.x.max_files: expected a positive integer, got ${JSON.stringify(bad)}`);
    }
  });

  test('an unknown sub-key and a non-object entry throw with the full path', () => {
    expect(() => readPrSizing(init('x', { max_criteria: 3 }))).toThrow(`${P}.x.max_criteria: unknown key`);
    expect(() => readPrSizing(init('x', 5))).toThrow(`${P}.x: expected an object, got 5`);
    expect(() => readPrSizing(withBlock({ initiatives: [] }))).toThrow(`${P}: expected an object, got []`);
  });

  test('an absent block gives {} and the shared defaults are never mutated', () => {
    expect(readPrSizing(withBlock({})).initiatives).toEqual({});
    readPrSizing(init('x', { max_files: 20 }));
    expect(PR_SIZING_DEFAULTS.initiatives).toEqual({});
    expect(readPrSizing(withBlock({})).initiatives).not.toBe(PR_SIZING_DEFAULTS.initiatives);
  });
});

describe('sizingForIssue', () => {
  const sizing = readPrSizing(withBlock({ initiatives: { x: { max_files: 20 } } }));

  test('an entry with an overridden initiative gets that initiative budgets', () => {
    expect(sizingForIssue(sizing, { initiative: 'x' }, 2).max_files).toBe(20);
    expect(sizingForIssue(sizing, { initiative: 'x' }, 1).max_files).toBe(20);
  });

  test('no initiative or no entry returns the same sizing object', () => {
    expect(sizingForIssue(sizing, {}, 2)).toBe(sizing);
    expect(sizingForIssue(sizing, undefined, 2)).toBe(sizing);
  });

  test('an unlisted initiative keeps the global line, file and domain budgets and the milestone ones', () => {
    const { max_loc, max_files, max_domains } = PR_SIZING_BUDGETS;
    expect(sizingForIssue(sizing, { initiative: 'other' }, 2)).toMatchObject({ max_loc, max_files, max_domains, ...MILESTONE_BUDGETS });
  });

  test('a lone issue of an initiative keeps the global task limit', () => {
    expect(sizingForIssue(sizing, { initiative: 'other' }, 1).max_criteria).toBe(PR_SIZING_BUDGETS.max_criteria);
  });
});
