import { describe, expect, test } from 'bun:test';
import { effectiveConfig, flagRefusals, launchRefusal, renderEffectiveConfig } from './launch-flags.ts';

const BASE = { repo: 'acme/widgets', target_branch: 'main', forge: 'github', merge_mode: 'leave-open', parallel_max: 3 };

describe('flagRefusals', () => {
  const FULL = {
    ...BASE,
    scope_milestone: 'v2',
    scope_labels: ['bug', 'ui'],
    usage_budget: { enabled: true, five_hour: { no_spawn_at: 55, stop_workers_at: 60 } },
    kaizen: { enabled: false },
    docs_governance: { enabled: true },
  };
  const SAME = { mergeMode: 'leave-open', scopeMilestone: 'v2', scopeLabels: ['ui', 'bug', 'ui'], parallelMax: 3, stopWorkersAt: 60, usageBudget: true, kaizen: false, staging: true };

  test('no flag, and every flag that matches the config, is not refused', () => {
    expect(flagRefusals(FULL, {})).toEqual([]);
    expect(flagRefusals(FULL, SAME)).toEqual([]);
  });

  test.each([
    ['--merge-mode immediate', 'merge_mode leave-open', { mergeMode: 'immediate' }],
    ['--scope-milestone v1', 'scope_milestone v2', { scopeMilestone: 'v1' }],
    ['--scope-labels bug', 'scope_labels bug,ui', { scopeLabels: ['bug'] }],
    ['--parallel-max 4', 'parallel_max 3', { parallelMax: 4 }],
    ['--stop-workers-at 70', 'usage_budget.five_hour.stop_workers_at 60', { stopWorkersAt: 70 }],
    ['--usage-budget off', 'usage_budget.enabled true', { usageBudget: false }],
    ['--kaizen on', 'kaizen.enabled false', { kaizen: true }],
    ['--staging off', 'docs_governance.enabled true', { staging: false }],
  ])('%s is refused with one line naming the flag and the key', (flag, key, flags) => {
    expect(flagRefusals(FULL, { ...SAME, ...flags })).toEqual([`${flag} refused: config.json gives ${key}, and the run reads only config.json; change it there or drop the flag`]);
  });

  test('a flag is held to the default of an unset key', () => {
    expect(flagRefusals({}, { parallelMax: 4, kaizen: false, staging: true })).toEqual([]);
    expect(flagRefusals({}, { mergeMode: 'immediate', scopeMilestone: 'v1', scopeLabels: ['bug'] }).map((line) => /gives (.*?),/.exec(line)?.[1])).toEqual(['merge_mode unset', 'scope_milestone unset', 'scope_labels none']);
  });

  const gives = (config: Record<string, unknown>, flags: Parameters<typeof flagRefusals>[1]) => flagRefusals({ ...BASE, ...config }, flags).map((line) => /gives (.*), and the run/.exec(line)?.[1]);

  test.each([
    ['scaling with the budget off stays at parallel_max', { scaling: { cap: 8 } }, 3, 8, 'parallel_max 3'],
    ['scaling with the budget on goes to its cap', { scaling: { cap: 8 }, usage_budget: { enabled: true } }, 8, 3, 'scaling.cap 8'],
    ['a scaling cap below parallel_max holds either way', { scaling: { cap: 2 } }, 2, 3, 'scaling.cap 2'],
    ['a scaling floor above parallel_max raises the default cap', { scaling: { floor: 5 }, usage_budget: { enabled: true } }, 5, 3, 'scaling.floor 5'],
    ['a scaling block without a cap stays at parallel_max', { scaling: {}, usage_budget: { enabled: true } }, 3, 4, 'parallel_max 3'],
    ['the incident cap lowers it', { scaling: { cap: 8 }, usage_budget: { enabled: true }, incident_mode: { enabled: true } }, 1, 3, 'incident_mode.parallel_max_override 1'],
    ['an incident cap above parallel_max does not raise it', { incident_mode: { enabled: true, parallel_max_override: 8 } }, 3, 8, 'parallel_max 3'],
  ])('--parallel-max: %s', (_name, config, limit, other, line) => {
    expect(gives(config, { parallelMax: limit })).toEqual([]);
    expect(gives(config, { parallelMax: other })).toEqual([line]);
  });

  test('--parallel-max matches no invalid scaling block', () => {
    expect(gives({ scaling: { cap: 0 } }, { parallelMax: 3 })).toEqual(['scaling invalid']);
  });

  test('--stop-workers-at matches the active five-hour stop line even when sizing is off, and is refused when five_hour is excluded', () => {
    const five_hour = { no_spawn_at: 55, stop_workers_at: 60 };
    expect(gives({ usage_budget: { enabled: false, five_hour } }, { stopWorkersAt: 60 })).toEqual([]);
    expect(gives({ usage_budget: { enabled: false, five_hour } }, { stopWorkersAt: 70 })).toEqual(['usage_budget.five_hour.stop_workers_at 60']);
    expect(gives({}, { stopWorkersAt: 90 })).toEqual([]);
    expect(gives({}, { stopWorkersAt: 70 })).toEqual(['usage_budget.five_hour.stop_workers_at 90']);
    expect(gives({ usage_budget: { enabled: true, windows: ['seven_day'], five_hour } }, { stopWorkersAt: 60 })).toEqual(['usage_budget.windows seven_day']);
    expect(gives({ usage_budget: { enabled: true, windows: ['five_hour'], five_hour } }, { stopWorkersAt: 60 })).toEqual([]);
  });

  test('an invalid usage_budget block matches no budget flag', () => {
    expect(gives({ usage_budget: { enabled: 'yes' } }, { stopWorkersAt: 60, usageBudget: false })).toEqual(['usage_budget invalid', 'usage_budget invalid']);
  });

  test('a value that is not one plain word is quoted, so the difference shows', () => {
    expect(gives({ scope_labels: ['a,b'], scope_milestone: 'v2 ' }, { scopeLabels: ['a', 'b'], scopeMilestone: 'v2' })).toEqual(['scope_milestone "v2 "', 'scope_labels "a,b"']);
  });
});

describe('launchRefusal', () => {
  test('a complete config is not refused', () => {
    expect(launchRefusal(BASE)).toBeNull();
    expect(launchRefusal({ ...BASE, decisions: { mode: 'park' } })).toBeNull();
  });

  test('an unset or empty merge_mode refuses with the R-002 line, never picking one', () => {
    const line = 'merge_mode is unset; print-only mode cannot ask for it (R-002)';
    expect(launchRefusal({ repo: 'a/b' })).toBe(line);
    expect(launchRefusal({ ...BASE, merge_mode: '' })).toBe(line);
  });

  test('an unknown merge_mode refuses with one line naming the key and the valid set', () => {
    const line = launchRefusal({ ...BASE, merge_mode: 'yolo' });
    expect(line).toContain('merge_mode');
    expect(line).toContain('yolo');
    expect(line).toContain('immediate, gated-batch, leave-open');
    expect(line).not.toContain('\n');
  });

  test('decisions.mode ask refuses with one line naming the key', () => {
    const line = launchRefusal({ ...BASE, decisions: { mode: 'ask' } });
    expect(line).toContain('decisions.mode');
    expect(line).not.toContain('\n');
  });
});

describe('effectiveConfig', () => {
  test('reports the nine launch settings of the config', () => {
    const config = { ...BASE, scope_milestone: 'v2', scope_labels: ['bug'], kaizen: { enabled: false }, usage_budget: { enabled: true, five_hour: { no_spawn_at: 55, stop_workers_at: 60 } } };
    expect(effectiveConfig(config)).toEqual({
      merge_mode: 'leave-open',
      scope_milestone: 'v2',
      scope_labels: ['bug'],
      parallel_max: 3,
      'usage_budget.enabled': true,
      'usage_budget.five_hour.stop_workers_at': 60,
      'kaizen.enabled': false,
      'docs_governance.enabled': true,
      'decisions.mode': 'park',
    });
  });

  test('an unset setting reads as null, the whole backlog, or its default', () => {
    expect(effectiveConfig({ repo: 'a/b' })).toMatchObject({ merge_mode: null, scope_milestone: null, scope_labels: [], 'kaizen.enabled': false, 'docs_governance.enabled': true, 'decisions.mode': 'park' });
  });
});

describe('renderEffectiveConfig', () => {
  test('writes one line per setting, spelling unset and empty values', () => {
    expect(renderEffectiveConfig({ lane: null, kinds: [], only: ['a', 'b'], max: 3 } as never)).toBe('## Effective config\n\n- lane: unset\n- kinds: none\n- only: a,b\n- max: 3\n');
  });
});
