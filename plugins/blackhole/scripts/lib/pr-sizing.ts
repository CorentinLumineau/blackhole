// `wave_scheduling.pr_sizing` (config-template.md): a typed reader with defaults and the
// effective-mode resolver. The declared mode is what the config asks for; the effective mode is what
// dispatch may act on, and stays `issue` until every condition below holds.

export type PrSizingMode = 'issue' | 'milestone';

export type PrSizingWeights = {
  milestone_plan: number;
  root_cause: number;
  epic: number;
  touch_paths: number;
  forge_milestone: number;
  depends_on: number;
  area_label: number;
  task_type: number;
};

export type PrSizingSizeLoc = { xs: number; s: number; m: number; l: number; xl: number };

export type PrSizing = {
  mode: PrSizingMode;
  consumer_gate_ready: boolean;
  max_loc: number;
  max_files: number;
  max_issues: number;
  max_criteria: number;
  max_domains: number;
  join_threshold: number;
  mean_threshold: number;
  weights: PrSizingWeights;
  size_loc: PrSizingSizeLoc;
  ac_tag_pattern: string | null;
  gate_tiers: string[] | null;
};

export const PR_SIZING_DEFAULTS: PrSizing = {
  mode: 'milestone',
  consumer_gate_ready: false,
  max_loc: 600,
  max_files: 12,
  max_issues: 5,
  max_criteria: 12,
  max_domains: 3,
  join_threshold: 40,
  mean_threshold: 25,
  weights: { milestone_plan: 60, root_cause: 50, epic: 40, touch_paths: 30, forge_milestone: 25, depends_on: 20, area_label: 10, task_type: 5 },
  size_loc: { xs: 30, s: 80, m: 200, l: 400, xl: 800 },
  ac_tag_pattern: null,
  gate_tiers: null,
};

const fresh = (): PrSizing => ({ ...PR_SIZING_DEFAULTS, weights: { ...PR_SIZING_DEFAULTS.weights }, size_loc: { ...PR_SIZING_DEFAULTS.size_loc } });

/** False until the grouping engine ships; the one switch that keeps every config at `issue` dispatch. */
export const PR_SIZING_ENGINE_ACTIVE = false;

const ROOT = 'wave_scheduling.pr_sizing';

const describe = (value: unknown): string => JSON.stringify(value) ?? String(value);
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

const rejectUnknown = (path: string, block: Record<string, unknown>, known: string[]): void => {
  const extra = Object.keys(block).find((key) => !known.includes(key));
  if (extra !== undefined) throw new Error(`${path}.${extra}: unknown key`);
};

const integer = (path: string, value: unknown, min: 0 | 1): number => {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min) {
    throw new Error(`${path}: expected a ${min === 1 ? 'positive' : 'non-negative'} integer, got ${describe(value)}`);
  }
  return value;
};

const group = <T extends Record<string, number>>(path: string, raw: unknown, defaults: T, min: 0 | 1): T => {
  if (raw === undefined) return { ...defaults };
  if (!isObject(raw)) throw new Error(`${path}: expected an object, got ${describe(raw)}`);
  rejectUnknown(path, raw, Object.keys(defaults));
  const out: Record<string, number> = { ...defaults };
  for (const [key, value] of Object.entries(raw)) out[key] = integer(`${path}.${key}`, value, min);
  return out as T;
};

const SCALARS = ['max_loc', 'max_files', 'max_issues', 'max_criteria', 'max_domains', 'join_threshold', 'mean_threshold'] as const;

/**
 * The block under `wave_scheduling.pr_sizing`, with defaults filled in. An absent block declares
 * `issue`; a present block that omits `mode` declares `milestone`. A wrong type or an unknown key
 * throws an `Error` that starts with the full key path.
 */
export function readPrSizing(config: Record<string, unknown>): PrSizing {
  const wave = config.wave_scheduling;
  const raw = isObject(wave) ? wave.pr_sizing : undefined;
  if (raw === undefined) return { ...fresh(), mode: 'issue' };
  if (!isObject(raw)) throw new Error(`${ROOT}: expected an object, got ${describe(raw)}`);
  rejectUnknown(ROOT, raw, Object.keys(PR_SIZING_DEFAULTS));

  const sizing = fresh();
  if (raw.mode !== undefined) {
    if (raw.mode !== 'issue' && raw.mode !== 'milestone') throw new Error(`${ROOT}.mode: expected "issue" or "milestone", got ${describe(raw.mode)}`);
    sizing.mode = raw.mode;
  }
  if (raw.consumer_gate_ready !== undefined) {
    if (typeof raw.consumer_gate_ready !== 'boolean') throw new Error(`${ROOT}.consumer_gate_ready: expected a boolean, got ${describe(raw.consumer_gate_ready)}`);
    sizing.consumer_gate_ready = raw.consumer_gate_ready;
  }
  for (const key of SCALARS) if (raw[key] !== undefined) sizing[key] = integer(`${ROOT}.${key}`, raw[key], 1);
  sizing.weights = group(`${ROOT}.weights`, raw.weights, PR_SIZING_DEFAULTS.weights, 0);
  sizing.size_loc = group(`${ROOT}.size_loc`, raw.size_loc, PR_SIZING_DEFAULTS.size_loc, 1);

  if (raw.ac_tag_pattern !== undefined && raw.ac_tag_pattern !== null) {
    if (typeof raw.ac_tag_pattern !== 'string') throw new Error(`${ROOT}.ac_tag_pattern: expected a string or null, got ${describe(raw.ac_tag_pattern)}`);
    try {
      new RegExp(raw.ac_tag_pattern);
    } catch (error) {
      throw new Error(`${ROOT}.ac_tag_pattern: not a valid regular expression (${error instanceof Error ? error.message : String(error)})`);
    }
    sizing.ac_tag_pattern = raw.ac_tag_pattern;
  }
  if (raw.gate_tiers !== undefined && raw.gate_tiers !== null) {
    if (!Array.isArray(raw.gate_tiers) || !raw.gate_tiers.every((t) => typeof t === 'string')) {
      throw new Error(`${ROOT}.gate_tiers: expected an array of strings or null, got ${describe(raw.gate_tiers)}`);
    }
    sizing.gate_tiers = raw.gate_tiers as string[];
  }
  return sizing;
}

export type EffectiveMode = { declared: PrSizingMode; effective: PrSizingMode; reasons: string[] };

/** `milestone` only when the declared mode is `milestone` and the engine, the consumer gate and the tag convention are all in place; `reasons` names each unmet condition. */
export function resolveEffectiveMode(sizing: PrSizing): EffectiveMode {
  if (sizing.mode === 'issue') return { declared: 'issue', effective: 'issue', reasons: [] };
  const reasons: string[] = [];
  if (!PR_SIZING_ENGINE_ACTIVE) reasons.push('grouping engine not active');
  if (sizing.consumer_gate_ready !== true) reasons.push('consumer_gate_ready is not true');
  if (typeof sizing.ac_tag_pattern !== 'string') reasons.push('ac_tag_pattern is not set');
  return { declared: 'milestone', effective: reasons.length === 0 ? 'milestone' : 'issue', reasons };
}
