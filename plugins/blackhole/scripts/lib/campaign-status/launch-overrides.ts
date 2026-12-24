import { writeGovernanceActive, type DocsGovernanceConfig } from '../merge-gate/review-artifact.ts';
import { isObject } from '../worker-json/predicates.ts';
import { MERGE_MODES } from '../merge-modes.ts';
import { parallelMaxOf, resolveBudgetSettings } from './budget.ts';
import { usageCapsPatch } from './usage-caps.ts';
import { decisionsMode } from './pending-decisions.ts';
import type { LaunchOverrides } from './types.ts';

// The headless launch (`/blackhole run --unattended`, `launch-gate.md` § Print-only mode): the whole
// launch configuration comes from `config.json` plus per-invocation flags. Everything here is pure; the
// overridden copy feeds `buildLaunchSummary` and is never written back.

type Config = Record<string, unknown>;

/** Flag names in the order `overridden` lists them. */
const FLAG_ORDER: ReadonlyArray<readonly [keyof LaunchOverrides, string]> = [
  ['mergeMode', '--merge-mode'],
  ['scopeMilestone', '--scope-milestone'],
  ['scopeLabels', '--scope-labels'],
  ['parallelMax', '--parallel-max'],
  ['stopWorkersAt', '--stop-workers-at'],
  ['usageBudget', '--usage-budget'],
  ['kaizen', '--kaizen'],
  ['staging', '--staging'],
];

/**
 * A copy of `config` with this invocation's overrides applied, and the flags that were given.
 * The usage-budget flags go through `usageCapsPatch`, the same patch the Adjust flow writes, so the
 * 5-hour no-spawn line keeps its gap under the stop line. Throws the resolver's message on an invalid stop line.
 */
export function applyLaunchOverrides(config: Config, overrides: LaunchOverrides): { config: Config; overridden: string[] } {
  const out: Config = structuredClone(config);
  if (overrides.mergeMode !== undefined) out.merge_mode = overrides.mergeMode;
  if (overrides.scopeMilestone !== undefined) out.scope_milestone = overrides.scopeMilestone;
  if (overrides.scopeLabels !== undefined) out.scope_labels = [...overrides.scopeLabels];
  if (overrides.parallelMax !== undefined) out.parallel_max = overrides.parallelMax;
  if (overrides.usageBudget !== undefined || overrides.stopWorkersAt !== undefined) {
    const current = (isObject(out.usage_budget) ? out.usage_budget : {});
    out.usage_budget = usageCapsPatch({ enabled: overrides.usageBudget ?? current.enabled === true, stopWorkersAt: overrides.stopWorkersAt ?? null }, current);
  }
  if (overrides.kaizen !== undefined) out.kaizen = { ...(isObject(out.kaizen) ? out.kaizen : {}), enabled: overrides.kaizen };
  if (overrides.staging !== undefined) out.docs_governance = { ...(isObject(out.docs_governance) ? out.docs_governance : {}), enabled: overrides.staging };
  return { config: out, overridden: FLAG_ORDER.filter(([key]) => overrides[key] !== undefined).map(([, flag]) => flag) };
}

/**
 * The one stderr line that stops a headless launch, or null. Required: a valid `merge_mode`, which is
 * never defaulted or picked for the owner (R-002), and a `decisions.mode` that parks, so questions wait
 * for `/blackhole decide` instead of blocking a run nobody is watching.
 */
export function launchRefusal(config: Config): string | null {
  const mode = config.merge_mode;
  if (mode === undefined || mode === null || mode === '') return 'merge_mode is unset; print-only mode cannot ask for it (R-002)';
  if (typeof mode !== 'string' || !(MERGE_MODES as readonly string[]).includes(mode)) {
    return `merge_mode ${JSON.stringify(mode)} is not one of ${MERGE_MODES.join(', ')}; print-only mode cannot ask for it (R-002)`;
  }
  if (decisionsMode(config) === 'ask') return 'decisions.mode is "ask"; an unattended run must park its questions: set it to "park" or remove it';
  return null;
}

export type EffectiveConfig = {
  merge_mode: string | null;
  scope_milestone: string | null;
  scope_labels: string[];
  parallel_max: number;
  'usage_budget.enabled': boolean;
  'usage_budget.five_hour.stop_workers_at': number | null;
  'kaizen.enabled': boolean;
  'docs_governance.enabled': boolean;
  'decisions.mode': 'park' | 'ask';
  overridden: string[];
};

/** The nine launch settings as the run will see them, plus the flags that overrode config. */
export function effectiveConfig(config: Config, overridden: string[]): EffectiveConfig {
  const budget = resolveBudgetSettings(config).budget;
  const mode = config.merge_mode;
  return {
    merge_mode: typeof mode === 'string' && mode !== '' ? mode : null,
    scope_milestone: typeof config.scope_milestone === 'string' && config.scope_milestone !== '' ? config.scope_milestone : null,
    scope_labels: Array.isArray(config.scope_labels) ? config.scope_labels.filter((l): l is string => typeof l === 'string') : [],
    parallel_max: parallelMaxOf(config),
    'usage_budget.enabled': budget?.enabled ?? false,
    'usage_budget.five_hour.stop_workers_at': budget?.five_hour.stop_workers_at ?? null,
    'kaizen.enabled': (isObject(config.kaizen) ? config.kaizen : {}).enabled === true,
    'docs_governance.enabled': writeGovernanceActive(config.docs_governance as DocsGovernanceConfig | undefined),
    'decisions.mode': decisionsMode(config),
    overridden,
  };
}

/** The Effective config block of the text output: one `key: value` line per setting, the overridden flags last. */
export function renderEffectiveConfig(effective: EffectiveConfig): string {
  const { overridden, ...settings } = effective;
  return [
    '## Effective config',
    '',
    ...Object.entries(settings).map(([key, value]) => `- ${key}: ${value === null ? 'unset' : Array.isArray(value) ? (value.length ? value.join(',') : 'none') : String(value)}`),
    `- overridden: ${overridden.length ? overridden.join(' ') : 'none'}`,
    '',
  ].join('\n');
}
