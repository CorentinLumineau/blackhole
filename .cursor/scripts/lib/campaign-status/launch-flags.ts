import { isDeepStrictEqual } from 'util';
import { writeGovernanceActive, type DocsGovernanceConfig } from '../merge-gate/review-artifact.ts';
import { isObject } from '../worker-json/predicates.ts';
import { MERGE_MODES } from '../merge-modes.ts';
import { parallelMaxOf, resolveBudgetSettings } from './budget.ts';
import { decisionsMode } from './pending-decisions.ts';
import type { LaunchFlags } from './types.ts';

// The headless launch (`/blackhole run --unattended`, `launch-gate.md` § Headless run). Every reader of a launch
// setting reads `config.json`, so a flag cannot change the run: it states what the caller expects, and one that
// differs refuses the launch. Everything here is pure.

type Config = Record<string, unknown>;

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
};

/** The nine launch settings as the run reads them, defaults included. */
export function effectiveConfig(config: Config): EffectiveConfig {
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
  };
}

type Setting = EffectiveConfig[keyof EffectiveConfig];

const spell = (value: Setting): string => (value === null ? 'unset' : Array.isArray(value) ? value.join(',') || 'none' : String(value));

const FLAGS: ReadonlyArray<readonly [keyof LaunchFlags, string, keyof EffectiveConfig]> = [
  ['mergeMode', '--merge-mode', 'merge_mode'],
  ['scopeMilestone', '--scope-milestone', 'scope_milestone'],
  ['scopeLabels', '--scope-labels', 'scope_labels'],
  ['parallelMax', '--parallel-max', 'parallel_max'],
  ['stopWorkersAt', '--stop-workers-at', 'usage_budget.five_hour.stop_workers_at'],
  ['usageBudget', '--usage-budget', 'usage_budget.enabled'],
  ['kaizen', '--kaizen', 'kaizen.enabled'],
  ['staging', '--staging', 'docs_governance.enabled'],
];

/** Scope labels are a set: neither their order nor a repeat makes a difference. */
const isSameSetting = (a: Setting, b: Setting): boolean =>
  Array.isArray(a) && Array.isArray(b) ? isDeepStrictEqual(new Set(a), new Set(b)) : a === b;

/** One line for each given flag that differs from the setting the run reads, naming the flag and the key. */
export function flagRefusals(config: Config, flags: LaunchFlags): string[] {
  const settings = effectiveConfig(config);
  return FLAGS.flatMap(([name, flag, key]) => {
    const given = flags[name];
    if (given === undefined || isSameSetting(given, settings[key])) return [];
    const value = typeof given === 'boolean' ? (given ? 'on' : 'off') : spell(given);
    return [`${flag} ${value} refused: config.json gives ${key} ${spell(settings[key])}, and the run reads only config.json; change it there or drop the flag`];
  });
}

/** The Effective config block of the text output: one `key: value` line per setting. */
export function renderEffectiveConfig(effective: EffectiveConfig): string {
  return ['## Effective config', '', ...Object.entries(effective).map(([key, value]) => `- ${key}: ${spell(value)}`), ''].join('\n');
}
