import { describe, expect, test } from 'bun:test';
import { applyLaunchOverrides, effectiveConfig, launchRefusal, renderEffectiveConfig } from './launch-overrides.ts';

const BASE = { repo: 'acme/widgets', target_branch: 'main', forge: 'github', merge_mode: 'leave-open', parallel_max: 3 };

describe('applyLaunchOverrides', () => {
  test('returns an overridden copy and leaves the input untouched', () => {
    const input = structuredClone(BASE);
    const { config, overridden } = applyLaunchOverrides(input, { mergeMode: 'immediate', parallelMax: 5 });
    expect(config).toMatchObject({ merge_mode: 'immediate', parallel_max: 5 });
    expect(input).toEqual(BASE);
    expect(overridden).toEqual(['--merge-mode', '--parallel-max']);
  });

  test('no override returns an equal config and an empty overridden list', () => {
    const { config, overridden } = applyLaunchOverrides(BASE, {});
    expect(config).toEqual(BASE);
    expect(overridden).toEqual([]);
  });

  test('sets scope milestone and labels', () => {
    const { config, overridden } = applyLaunchOverrides(BASE, { scopeMilestone: 'v3', scopeLabels: ['a', 'b'] });
    expect(config).toMatchObject({ scope_milestone: 'v3', scope_labels: ['a', 'b'] });
    expect(overridden).toEqual(['--scope-milestone', '--scope-labels']);
  });

  test('usage budget flags merge into the block through usageCapsPatch, keeping every other key', () => {
    const base = { ...BASE, usage_budget: { enabled: false, windows: ['five_hour'], weekly: { target_at_reset: 80 } } };
    const { config, overridden } = applyLaunchOverrides(base, { usageBudget: true, stopWorkersAt: 60 });
    expect(config.usage_budget).toMatchObject({ enabled: true, windows: ['five_hour'], five_hour: { no_spawn_at: 55, stop_workers_at: 60 }, weekly: { target_at_reset: 80 } });
    expect(overridden).toEqual(['--stop-workers-at', '--usage-budget']);
  });

  test('--stop-workers-at alone keeps the configured enabled flag', () => {
    const { config } = applyLaunchOverrides({ ...BASE, usage_budget: { enabled: true } }, { stopWorkersAt: 70 });
    expect(config.usage_budget).toMatchObject({ enabled: true, five_hour: { stop_workers_at: 70 } });
  });

  test('--usage-budget alone leaves the 5-hour lines alone', () => {
    const { config } = applyLaunchOverrides({ ...BASE, usage_budget: { enabled: true, five_hour: { no_spawn_at: 40, stop_workers_at: 50 } } }, { usageBudget: false });
    expect(config.usage_budget).toMatchObject({ enabled: false, five_hour: { no_spawn_at: 40, stop_workers_at: 50 } });
  });

  test('kaizen and staging flip only their enabled key', () => {
    const base = { ...BASE, kaizen: { enabled: false, trigger: 'on-empty' }, docs_governance: { enabled: true } };
    const { config, overridden } = applyLaunchOverrides(base, { kaizen: true, staging: false });
    expect(config.kaizen).toEqual({ enabled: true, trigger: 'on-empty' });
    expect(config.docs_governance).toEqual({ enabled: false });
    expect(overridden).toEqual(['--kaizen', '--staging']);
  });

  test('an invalid stop line throws the budget resolver message', () => {
    expect(() => applyLaunchOverrides(BASE, { stopWorkersAt: 3 })).toThrow(/stop_workers_at/);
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

  test('a merge_mode override clears the unset refusal', () => {
    const { config } = applyLaunchOverrides({ repo: 'a/b' }, { mergeMode: 'gated-batch' });
    expect(launchRefusal(config)).toBeNull();
  });
});

describe('effectiveConfig', () => {
  test('reports the nine launch settings after overrides, with the overridden flags', () => {
    const { config, overridden } = applyLaunchOverrides(
      { ...BASE, scope_milestone: 'v2', kaizen: { enabled: false }, usage_budget: { enabled: true } },
      { mergeMode: 'immediate', scopeLabels: ['bug'], stopWorkersAt: 60, staging: true },
    );
    expect(effectiveConfig(config, overridden)).toEqual({
      merge_mode: 'immediate',
      scope_milestone: 'v2',
      scope_labels: ['bug'],
      parallel_max: 3,
      'usage_budget.enabled': true,
      'usage_budget.five_hour.stop_workers_at': 60,
      'kaizen.enabled': false,
      'docs_governance.enabled': true,
      'decisions.mode': 'park',
      overridden: ['--merge-mode', '--scope-labels', '--stop-workers-at', '--staging'],
    });
  });

  test('an unset setting reads as null, the whole backlog, or its default', () => {
    const out = effectiveConfig({ repo: 'a/b' }, []);
    expect(out).toMatchObject({ merge_mode: null, scope_milestone: null, scope_labels: [], 'kaizen.enabled': false, 'docs_governance.enabled': true, 'decisions.mode': 'park', overridden: [] });
  });
});

describe('renderEffectiveConfig', () => {
  test('writes one line per setting, spelling unset and empty values, with the overridden flags last', () => {
    const text = renderEffectiveConfig({ lane: null, kinds: [], only: ['a', 'b'], max: 3, overridden: ['--max', '--only'] } as never);
    expect(text).toBe(
      '## Effective config\n\n- lane: unset\n- kinds: none\n- only: a,b\n- max: 3\n- overridden: --max --only\n',
    );
    expect(renderEffectiveConfig({ overridden: [] } as never)).toBe('## Effective config\n\n- overridden: none\n');
  });
});
