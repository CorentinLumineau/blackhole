import { CONFIDENCE_THRESHOLD, NEVER_BYPASS } from '../config-defaults.ts';
import type { ReleaseDiscovery } from '../release-discovery.ts';
import { readReleaseContract, type VersionBumpModel } from '../version-bump-model.ts';
import { DEFAULT_RATE_LIMIT_MAX_AGE_SECONDS } from '../rate-limit-cache.ts';
import { DEFAULT_RESOURCE_GATE } from '../resource-gate.ts';
import { parallelMaxOf, resolveBudgetSettings } from './budget.ts';
import type { BudgetPanel, GateOption, LaunchRow, LaunchRowKey } from './types.ts';

// The launch summary's config rows: Pacing (run form), Autonomy, Resource policy, Wave scheduling and
// the Other config catch-all. Pure: each builder takes the config and the budget panel already read.

/**
 * A row's claim on `config.json`: a whole block (a string) or only the listed depth-1 keys of a block.
 * A whole-block claim is allowed only when the row's value reads the whole block, and is exclusive.
 * A row that reads a block partly claims exactly the keys its value reads; the block's other keys
 * fall through to Other config, so no key reaches a run unseen. Two rows may claim disjoint key sets
 * of one block.
 */
export type RowClaim = string | { block: string; keys: readonly string[] };

export const LAUNCH_ROW_CLAIMS: Record<LaunchRowKey, readonly RowClaim[]> = {
  scope: ['repo', 'scope_milestone', 'scope_labels'],
  order: [],
  roadmap: [{ block: 'roadmap', keys: ['enabled', 'path'] }],
  merge: ['merge_mode'],
  pacing: [{ block: 'usage_budget', keys: ['enabled', 'five_hour', 'weekly', 'windows'] }],
  budget: ['parallel_max', { block: 'scaling', keys: ['floor', 'cap'] }],
  status_page: ['status_page'],
  kaizen_staging: [
    { block: 'kaizen', keys: ['enabled', 'trigger'] },
    { block: 'docs_governance', keys: ['enabled'] },
  ],
  release_contract: ['release'],
  autonomy: [{ block: 'autonomy', keys: ['mode', 'design_autonomy', 'plan_critic'] }],
  resource_policy: [],
  wave_scheduling: [{ block: 'wave_scheduling', keys: ['hot_files_max_one_per_wave'] }],
  peers: [{ block: 'usage_budget', keys: ['coordination'] }],
  decisions: ['decisions'],
  other_config: [],
};

/** Each row's `label`: the text the table shows and the `Launch summary` declarations name. */
export const LAUNCH_ROW_LABELS: Record<LaunchRowKey, string> = {
  scope: 'Scope',
  order: 'Order',
  roadmap: 'Roadmap',
  merge: 'Merge',
  pacing: 'Pacing',
  budget: 'Budget',
  status_page: 'Status page',
  kaizen_staging: 'Kaizen and staging',
  release_contract: 'Release contract',
  autonomy: 'Autonomy',
  resource_policy: 'Resource policy',
  wave_scheduling: 'Wave scheduling',
  peers: 'Peers',
  decisions: 'Decisions',
  other_config: 'Other config',
};

export const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;


type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const sub = (config: Obj, block: string): Obj => (isObj(config[block]) ? (config[block] as Obj) : {});
const count = (v: unknown): number => (Array.isArray(v) ? v.length : 0);
const absent = (config: Obj, block: string): boolean => !Object.hasOwn(config, block);

const row = (key: LaunchRowKey, header: string, value: string, consequence: string): LaunchRow => ({
  key,
  label: LAUNCH_ROW_LABELS[key],
  header,
  value,
  consequence,
  adjustable: false,
});

const ageText = (seconds: number): string => (seconds < 90 ? `${Math.round(seconds)} s old` : `${Math.round(seconds / 60)} min old`);

const readingText = (b: BudgetPanel): string =>
  b.probed ? `reading source ${b.source ?? 'none'}${b.age_seconds === null ? '' : `, ${ageText(b.age_seconds)}`}` : `no reading (${b.reason ?? 'unknown'})`;

/** The Pacing row of a run: stop lines are always on; shows whether quota sizing is absent, off or on, the lines in force, the max reading age and where the reading came from. Display-only. */
export function runPacingRow(config: Obj, budget: BudgetPanel): LaunchRow {
  const maxAge = DEFAULT_RATE_LIMIT_MAX_AGE_SECONDS;
  const tail = [`pace gate max age ${maxAge} s`, readingText(budget)];
  const resolved = resolveBudgetSettings(config);
  const make = (state: string, consequence: string, ...detail: string[]): LaunchRow =>
    row('pacing', 'Pacing', [state, ...detail, ...tail].join(' · '), consequence);
  if (resolved.invalid !== null) return make('usage_budget invalid', 'usage_budget is invalid and ignored: workers run up to parallel_max whatever the usage.');
  const s = resolved.budget;
  const detail = [
    `5h ${s.five_hour.no_spawn_at}/${s.five_hour.stop_workers_at}%`,
    `weekly ${s.weekly.no_new_starts_at}/${s.weekly.stop_campaign_at}%`,
    `windows ${s.windows === null ? 'all' : s.windows.join('+')}`,
    `max ${plural(parallelMaxOf(config), 'worker')}`,
  ];
  if (absent(config, 'usage_budget')) {
    return make(
      'usage_budget absent',
      `Stop lines active (5h ${s.five_hour.no_spawn_at}/${s.five_hour.stop_workers_at}%, weekly ${s.weekly.no_new_starts_at}/${s.weekly.stop_campaign_at}%); sizing is off, workers keep parallel_max.`,
      ...detail,
    );
  }
  if (!s.enabled) {
    return make(
      'usage_budget disabled',
      `Stop lines active (5h ${s.five_hour.no_spawn_at}/${s.five_hour.stop_workers_at}%, weekly ${s.weekly.no_new_starts_at}/${s.weekly.stop_campaign_at}%); sizing is off, workers keep parallel_max.`,
      ...detail,
    );
  }
  return make(
    'usage_budget enabled',
    `Spawns stop at 5h ${s.five_hour.no_spawn_at}%, the campaign at weekly ${s.weekly.stop_campaign_at}%; a reading older than ${maxAge} s is not trusted.`,
    ...detail,
  );
}

/** The Autonomy row: the grant mode and the thresholds a route must clear to proceed without asking. Display-only. */
export function autonomyRow(config: Obj): LaunchRow {
  const a = sub(config, 'autonomy');
  const mode = typeof a.mode === 'string' ? a.mode : null;
  const design = a.design_autonomy !== false;
  const value = [`mode ${mode ?? 'unset'}`, `confidence threshold ${CONFIDENCE_THRESHOLD}`, `design autonomy ${design ? 'on' : 'off'}`, ...(a.plan_critic === false ? ['plan critic off'] : []), `${plural(NEVER_BYPASS.length, 'never-bypass trigger')}`].join(' · ');
  const consequence =
    mode === 'full'
      ? 'Split sign-offs, plan waivers and BLOCK remedies are decided without asking you; a design or concept approval still asks you.'
      : `Decisions proceed alone at confidence ${CONFIDENCE_THRESHOLD} or more; ${plural(NEVER_BYPASS.length, 'trigger')} always ask you.`;
  return row('autonomy', 'Autonomy', value, consequence);
}

/** The Resource policy row: the fixed resource and rate-limit cache thresholds every run applies. Display-only. */
export function resourcePolicyRow(): LaunchRow {
  const gate = DEFAULT_RESOURCE_GATE;
  const value = [`gate defers below ${gate.deferBelowMemMb} MB`, `pace max age ${DEFAULT_RATE_LIMIT_MAX_AGE_SECONDS} s`].join(' · ');
  return row('resource_policy', 'Resources', value, `The resource gate defers a batch below ${gate.deferBelowMemMb} MB free memory; the test-lock wrapper is mandatory.`);
}

/** The Wave scheduling row: the hot-file lock. Display-only. */
export function waveSchedulingRow(config: Obj): LaunchRow {
  if (absent(config, 'wave_scheduling')) return row('wave_scheduling', 'Waves', 'absent: defaults', 'No file is locked to one worker: parallel workers may collide on shared files.');
  const hot = count(sub(config, 'wave_scheduling').hot_files_max_one_per_wave);
  const consequence = hot ? `Each of ${plural(hot, 'hot file')} has at most one worker per wave.` : 'No file is locked to one worker: parallel workers may collide on shared files.';
  return row('wave_scheduling', 'Waves', plural(hot, 'hot file'), consequence);
}

/** Every key no row above claims, by name only: a top-level key, or `block.key` for a block a row reads only partly. Never a value. */
export function unclaimedKeys(config: Obj): string[] {
  const whole = new Set<string>();
  const keyed = new Map<string, Set<string>>();
  for (const claims of Object.values(LAUNCH_ROW_CLAIMS)) {
    for (const claim of claims) {
      if (typeof claim === 'string') whole.add(claim);
      else keyed.set(claim.block, new Set([...(keyed.get(claim.block) ?? []), ...claim.keys]));
    }
  }
  const out: string[] = [];
  for (const [key, value] of Object.entries(config)) {
    // Retired (ADR-059): the leftover warning on the Decisions / launch surfaces already names it.
    if (key === 'sleep_mode') continue;
    if (whole.has(key)) continue;
    const claimed = keyed.get(key);
    if (!claimed) out.push(key);
    else if (isObj(value)) out.push(...Object.keys(value).filter((k) => !claimed.has(k)).map((k) => `${key}.${k}`));
  }
  return out.sort();
}

/** The catch-all: what no other row shows, so a config block added later is never dropped from the gate. Display-only. */
export function otherConfigRow(config: Obj): LaunchRow {
  const names = unclaimedKeys(config);
  return row(
    'other_config',
    'Other',
    names.length ? names.join(', ') : 'none',
    names.length ? 'Keys no row above shows, by name only; their values are not printed.' : 'Every config key is shown in a row above.',
  );
}

/** Repo paths whose presence is reported, by name only, when no release contract is declared. */
export const RELEASE_EVIDENCE = ['.changeset', 'release-please-config.json', '.releaserc', '.releaserc.json', '.releaserc.js', 'cliff.toml', 'CHANGELOG.md'] as const;

const MAX_PRINTED_TRAILERS = 5;
const RELEASE_DEFAULTS = 'defaults: no PR trailer, no version bump by the plugin, no changelog edit';

/**
 * The launch gate's `Release contract:` advisory: declared (the four values), undeclared (release
 * evidence found in the repo by path name, never assumed) or invalid (the key-path error). Pure:
 * `exists` is injected; a throwing resolver reads as invalid, never aborts the launch.
 */
export function releaseContractLine(config: Obj, exists: (repoPath: string) => boolean): string {
  let contract;
  try {
    contract = readReleaseContract(config);
  } catch (error) {
    return `Release contract: invalid · ${error instanceof Error ? error.message : String(error)} · ${RELEASE_DEFAULTS}`;
  }
  if (!contract.declared) {
    const found = RELEASE_EVIDENCE.filter(exists);
    const evidence = found.length ? `found ${found.join(', ')} (nothing is assumed from them)` : 'no release tooling found';
    return `Release contract: undeclared · ${evidence} · ${RELEASE_DEFAULTS} · set release in config.json to declare`;
  }
  const shown = contract.prTrailers.slice(0, MAX_PRINTED_TRAILERS);
  const more = contract.prTrailers.length - shown.length;
  const trailers = `${plural(contract.prTrailers.length, 'PR trailer')} (${[...shown, ...(more > 0 ? [`+${more} more`] : [])].join(', ')})`;
  return [
    'Release contract: declared',
    `version_bump ${contract.versionBump.model}`,
    trailers,
    plural(contract.holdPaths.length, 'hold path'),
    `doc ${contract.doc ?? 'none'}`,
  ].join(' · ');
}

const CONFIRM: GateOption = { label: 'Confirm', description: 'Write the proposed release block to config.json.' };
const KEEP: GateOption = { label: 'Keep undeclared', description: 'Write nothing: the release contract stays undeclared and this card returns next launch.' };

/** The `release` block the Confirm answer writes: the current model and the trailers discovered in the recent history. */
export function proposedReleaseBlock(model: VersionBumpModel, discovery: ReleaseDiscovery): Obj {
  return { version_bump: model, pr_trailers: discovery.trailers.map((t) => t.key) };
}

/**
 * The Release contract question: only when `release` is undeclared and valid and a discovery was read.
 * Declared and invalid states stay with `releaseContractLine`. Pure: `discovery` is injected.
 */
export function releaseContractRow(config: Obj, discovery: ReleaseDiscovery | null): LaunchRow | null {
  if (discovery === null) return null;
  let contract;
  try {
    contract = readReleaseContract(config);
  } catch {
    return null;
  }
  if (contract.declared) return null;
  const names = discovery.trailers.map((t) => t.key);
  const shown = names.slice(0, MAX_PRINTED_TRAILERS);
  const more = names.length - shown.length;
  const trailers = names.length ? `${plural(names.length, 'PR trailer')} found (${[...shown, ...(more > 0 ? [`+${more} more`] : [])].join(', ')})` : 'no PR trailer found';
  return {
    ...row(
      'release_contract',
      'Release',
      ['undeclared', trailers, `proposed bump ${discovery.proposal.bump}`, `version_bump ${contract.versionBump.model}`].join(' · '),
      'Confirm writes the proposed release block, Edit writes yours, Keep undeclared writes nothing.',
    ),
    adjustable: true,
    options: [CONFIRM, { label: 'Edit', description: 'Open the release block form and write the block you give.' }, KEEP],
  };
}

export type ReleaseContractAnswer = { kind: 'confirm' } | { kind: 'edit'; release: Obj } | { kind: 'keep' };

/**
 * The `release` block after the owner's answer, or null for Keep undeclared (nothing to write).
 * Throws with the resolver's `release.` key-path message when the block is not a valid, declared contract.
 */
export function releaseContractPatch(answer: ReleaseContractAnswer, proposal: Obj): Obj | null {
  if (answer.kind === 'keep') return null;
  const block = answer.kind === 'confirm' ? proposal : answer.release;
  if (!isObj(block)) throw new Error('release: expected an object');
  if (!readReleaseContract({ release: block }).declared) throw new Error('release: declare at least one of version_bump, hold_paths, pr_trailers, doc');
  return block;
}
