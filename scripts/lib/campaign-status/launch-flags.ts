import { isDeepStrictEqual } from 'util';
import { writeGovernanceActive, type DocsGovernanceConfig } from '../merge-gate/review-artifact.ts';
import { isObject } from '../worker-json/predicates.ts';
import { MERGE_MODES } from '../merge-modes.ts';
import { readScaling } from '../scale.ts';
import type { UsageBudgetConfig } from '../usage-budget.ts';
import { incidentArmed, parallelMaxOf, resolveBudgetSettings } from './budget.ts';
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

/** Quoted unless it is one plain word, so a comma, a space or an empty name inside a value shows. */
const word = (value: string): string => (/^[\w.:/-]+$/.test(value) ? value : JSON.stringify(value));

const spell = (value: Setting): string =>
  value === null ? 'unset' : Array.isArray(value) ? value.map(word).join(',') || 'none' : typeof value === 'string' ? word(value) : String(value);

/** The config key that decides what the run does about a flag, with its value. */
type Decider = readonly [key: string, value: Setting];

/**
 * The most workers a run may reach, as `wave-plan.ts` and `decideScale` combine the settings: `parallel_max`, else
 * `scaling.cap`, which goes above it only while usage is read, and an armed incident cap when that is lower.
 */
function workerLimit(config: Config, isBudgetOn: boolean): Decider {
  const start = parallelMaxOf({ parallel_max: config.parallel_max });
  let limit: readonly [string, number] = ['parallel_max', start];
  try {
    const cap = readScaling(config, start)?.cap ?? start;
    if (cap < start || (cap > start && isBudgetOn)) {
      limit = [(config.scaling as Config).cap === undefined ? 'scaling.floor' : 'scaling.cap', cap];
    }
  } catch {
    return ['scaling', 'invalid'];
  }
  const incident = incidentArmed(config) ? parallelMaxOf(config) : limit[1];
  return incident < limit[1] ? ['incident_mode.parallel_max_override', incident] : limit;
}

/** What stops workers at a five-hour reading: nothing does with the budget off or that window left out. */
function fiveHourStop(budget: UsageBudgetConfig | null): Decider {
  if (!budget) return ['usage_budget', 'invalid'];
  if (!budget.enabled) return ['usage_budget.enabled', false];
  if (budget.windows && !budget.windows.includes('five_hour')) return ['usage_budget.windows', budget.windows];
  return ['usage_budget.five_hour.stop_workers_at', budget.five_hour.stop_workers_at];
}

const FLAGS: ReadonlyArray<readonly [keyof LaunchFlags, string]> = [
  ['mergeMode', '--merge-mode'],
  ['scopeMilestone', '--scope-milestone'],
  ['scopeLabels', '--scope-labels'],
  ['parallelMax', '--parallel-max'],
  ['stopWorkersAt', '--stop-workers-at'],
  ['usageBudget', '--usage-budget'],
  ['kaizen', '--kaizen'],
  ['staging', '--staging'],
];

/** Scope labels are a set: neither their order nor a repeat makes a difference. */
const isSameSetting = (a: Setting, b: Setting): boolean =>
  Array.isArray(a) && Array.isArray(b) ? isDeepStrictEqual(new Set(a), new Set(b)) : a === b;

/** One line for each given flag that differs from the setting that decides, naming the flag and the key. */
export function flagRefusals(config: Config, flags: LaunchFlags): string[] {
  const settings = effectiveConfig(config);
  const { budget } = resolveBudgetSettings(config);
  const deciders: Record<keyof LaunchFlags, Decider> = {
    mergeMode: ['merge_mode', settings.merge_mode],
    scopeMilestone: ['scope_milestone', settings.scope_milestone],
    scopeLabels: ['scope_labels', settings.scope_labels],
    parallelMax: workerLimit(config, budget?.enabled === true),
    stopWorkersAt: fiveHourStop(budget),
    usageBudget: budget ? ['usage_budget.enabled', budget.enabled] : ['usage_budget', 'invalid'],
    kaizen: ['kaizen.enabled', settings['kaizen.enabled']],
    staging: ['docs_governance.enabled', settings['docs_governance.enabled']],
  };
  return FLAGS.flatMap(([name, flag]) => {
    const given = flags[name];
    const [key, value] = deciders[name];
    if (given === undefined || isSameSetting(given, value)) return [];
    const stated = typeof given === 'boolean' ? (given ? 'on' : 'off') : spell(given);
    return [`${flag} ${stated} refused: config.json gives ${key} ${spell(value)}, and the run reads only config.json; change it there or drop the flag`];
  });
}

/** The Effective config block of the text output: one `key: value` line per setting. */
export function renderEffectiveConfig(effective: EffectiveConfig): string {
  return ['## Effective config', '', ...Object.entries(effective).map(([key, value]) => `- ${key}: ${spell(value)}`), ''].join('\n');
}
