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

  test('--parallel-max is held to the incident cap while it replaces parallel_max', () => {
    expect(flagRefusals({ ...BASE, incident_mode: { enabled: true } }, { parallelMax: 3 })[0]).toContain('parallel_max 1');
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
