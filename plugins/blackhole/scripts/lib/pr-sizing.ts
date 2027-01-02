// `wave_scheduling.pr_sizing` (config-template.md): a typed reader with defaults and the
// effective-mode resolver. The declared mode is what the config asks for; the effective mode is what
// dispatch may act on, and stays `issue` until every condition below holds.

import type { QueueIssue } from './campaign-status/types.ts';
import { touchPathsOverlap } from './stack-parent.ts';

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
  batch_verify: boolean;
  batch_gate_allows: boolean;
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
  /** Repo-relative globs: an issue that may touch one is never grouped. */
  solo_paths: readonly string[];
  /** An issue that carries one of these labels is never grouped. */
  solo_labels: readonly string[];
  /** How many issues of one topic a designed milestone may hold for their topic alone; null asks for a shared surface. */
  topic_issues: number | null;
  initiatives: Record<string, PrSizingBudgetOverride>;
};

/** Per-initiative override of the three grouping budgets a milestone PR is held to. */
export type PrSizingBudgetOverride = { max_loc?: number; max_files?: number; max_issues?: number };

/** Grouping budgets and affinity tuning; fixed, never read from config (`config-template.md` § Retired config keys). */
export const PR_SIZING_BUDGETS = {
  max_loc: 600,
  max_files: 12,
  max_issues: 5,
  max_criteria: 12,
  max_domains: 3,
  join_threshold: 40,
  mean_threshold: 25,
  weights: { milestone_plan: 60, root_cause: 50, epic: 40, touch_paths: 30, forge_milestone: 25, depends_on: 20, area_label: 10, task_type: 5 },
  size_loc: { xs: 30, s: 80, m: 200, l: 400, xl: 800 },
} as const satisfies Pick<PrSizing, 'max_loc' | 'max_files' | 'max_issues' | 'max_criteria' | 'max_domains' | 'join_threshold' | 'mean_threshold' | 'weights' | 'size_loc'>;

/**
 * What a milestone of an initiative is held to in place of the group budgets. Its issues share a surface, so their number is no
 * limit: lines, files and domains keep the pull request reviewable. `max_criteria` only stops a runaway plan; at the group value
 * it would be a limit on the number of issues again.
 */
export const MILESTONE_BUDGETS = { max_issues: Number.POSITIVE_INFINITY, max_criteria: 60 } as const satisfies Partial<PrSizing>;

/** Upper bound of a per-initiative override; a larger value is refused, never clamped. */
export const PR_SIZING_HARD_CEILINGS = { max_loc: 1200, max_files: 24, max_issues: 20 } as const satisfies Required<PrSizingBudgetOverride>;

/** The keys `readPrSizing` reads from `wave_scheduling.pr_sizing`, with their defaults. */
export const PR_SIZING_CONFIG_DEFAULTS = {
  mode: 'milestone',
  consumer_gate_ready: false,
  batch_verify: false,
  batch_gate_allows: false,
  ac_tag_pattern: null,
  gate_tiers: null,
  solo_paths: [],
  solo_labels: [],
  topic_issues: null,
  initiatives: {},
} as const satisfies Omit<PrSizing, keyof typeof PR_SIZING_BUDGETS>;

export const PR_SIZING_DEFAULTS: PrSizing = { ...PR_SIZING_CONFIG_DEFAULTS, ...PR_SIZING_BUDGETS, weights: { ...PR_SIZING_BUDGETS.weights }, size_loc: { ...PR_SIZING_BUDGETS.size_loc } };

const fresh = (): PrSizing => ({ ...PR_SIZING_DEFAULTS, weights: { ...PR_SIZING_DEFAULTS.weights }, size_loc: { ...PR_SIZING_DEFAULTS.size_loc }, solo_paths: [], solo_labels: [], initiatives: {} });

/** The grouping engine (`proposeGroups`, `planWave`, R6) is in; the effective mode still waits on `consumer_gate_ready` and `ac_tag_pattern`, so no config changes behaviour by this switch alone. */
export const PR_SIZING_ENGINE_ACTIVE = true;

const ROOT = 'wave_scheduling.pr_sizing';

const describe = (value: unknown): string => JSON.stringify(value) ?? String(value);
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

const rejectUnknown = (path: string, block: Record<string, unknown>, known: string[]): void => {
  const extra = Object.keys(block).find((key) => !known.includes(key));
  if (extra !== undefined) throw new Error(`${path}.${extra}: unknown key`);
};

const parseInitiatives = (raw: unknown): Record<string, PrSizingBudgetOverride> => {
  const path = `${ROOT}.initiatives`;
  if (!isObject(raw)) throw new Error(`${path}: expected an object, got ${describe(raw)}`);
  const out: Record<string, PrSizingBudgetOverride> = {};
  for (const [id, entry] of Object.entries(raw)) {
    const entryPath = `${path}.${id}`;
    if (!isObject(entry)) throw new Error(`${entryPath}: expected an object, got ${describe(entry)}`);
    rejectUnknown(entryPath, entry, Object.keys(PR_SIZING_HARD_CEILINGS));
    const override: PrSizingBudgetOverride = {};
    for (const key of Object.keys(PR_SIZING_HARD_CEILINGS) as (keyof typeof PR_SIZING_HARD_CEILINGS)[]) {
      const value = entry[key];
      if (value === undefined) continue;
      if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) throw new Error(`${entryPath}.${key}: expected a positive integer, got ${describe(value)}`);
      if (value > PR_SIZING_HARD_CEILINGS[key]) throw new Error(`${entryPath}.${key}: exceeds hard ceiling ${PR_SIZING_HARD_CEILINGS[key]}, got ${value}`);
      override[key] = value;
    }
    out[id] = override;
  }
  return out;
};

const BOOLEANS = ['consumer_gate_ready', 'batch_verify', 'batch_gate_allows'] as const;

/**
 * The block under `wave_scheduling.pr_sizing`, with defaults filled in. An absent block declares
 * `issue`; a present block that omits `mode` declares `milestone`. A `PR_SIZING_BUDGETS` key is
 * ignored, so a legacy config still loads and the fixed budget wins; only `initiatives.<id>` may
 * override `max_loc`, `max_files` and `max_issues`, up to `PR_SIZING_HARD_CEILINGS`. A wrong type or any other
 * unknown key throws an `Error` that starts with the full key path.
 */
export function readPrSizing(config: Record<string, unknown>): PrSizing {
  const wave = config.wave_scheduling;
  const raw = isObject(wave) ? wave.pr_sizing : undefined;
  if (raw === undefined) return { ...fresh(), mode: 'issue' };
  if (!isObject(raw)) throw new Error(`${ROOT}: expected an object, got ${describe(raw)}`);
  rejectUnknown(ROOT, raw, [...Object.keys(PR_SIZING_CONFIG_DEFAULTS), ...Object.keys(PR_SIZING_BUDGETS)]);

  const sizing = fresh();
  if (raw.mode !== undefined) {
    if (raw.mode !== 'issue' && raw.mode !== 'milestone') throw new Error(`${ROOT}.mode: expected "issue" or "milestone", got ${describe(raw.mode)}`);
    sizing.mode = raw.mode;
  }
  for (const key of BOOLEANS) {
    if (raw[key] === undefined) continue;
    if (typeof raw[key] !== 'boolean') throw new Error(`${ROOT}.${key}: expected a boolean, got ${describe(raw[key])}`);
    sizing[key] = raw[key];
  }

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
  if (raw.solo_paths !== undefined) {
    if (!Array.isArray(raw.solo_paths) || !raw.solo_paths.every((g) => typeof g === 'string' && g !== '' && !/^(?:\.{0,2}\/|!)|^\s|\s$|\\/.test(g))) {
      throw new Error(`${ROOT}.solo_paths: expected an array of globs relative to the repository root, got ${describe(raw.solo_paths)}`);
    }
    sizing.solo_paths = raw.solo_paths as string[];
  }
  if (raw.solo_labels !== undefined) {
    if (!Array.isArray(raw.solo_labels) || !raw.solo_labels.every((l) => typeof l === 'string' && l !== '' && l === l.trim())) {
      throw new Error(`${ROOT}.solo_labels: expected an array of label names, got ${describe(raw.solo_labels)}`);
    }
    sizing.solo_labels = raw.solo_labels as string[];
  }
  if (raw.topic_issues !== undefined && raw.topic_issues !== null) {
    const most = PR_SIZING_HARD_CEILINGS.max_issues;
    if (typeof raw.topic_issues !== 'number' || !Number.isInteger(raw.topic_issues) || raw.topic_issues < 2 || raw.topic_issues > most) {
      throw new Error(`${ROOT}.topic_issues: expected an integer from 2 to ${most} or null, got ${describe(raw.topic_issues)}`);
    }
    sizing.topic_issues = raw.topic_issues;
  }
  if (raw.initiatives !== undefined) sizing.initiatives = parseInitiatives(raw.initiatives);
  return sizing;
}

/** The sizing a milestone PR of `initiativeId` is held to: `MILESTONE_BUDGETS`, then the overrides of that initiative. Null is a design for no initiative yet. */
export function sizingForInitiative(sizing: PrSizing, initiativeId: string | null): PrSizing {
  return { ...sizing, ...MILESTONE_BUDGETS, ...(initiativeId === null ? {} : sizing.initiatives[initiativeId]) };
}

/**
 * The sizing a unit of `members` issues led by queue `entry` is held to: its initiative's (`sizingForInitiative`), or `sizing` itself
 * when the entry carries no `initiative`. A lone issue keeps the global `max_criteria`, which the plan-time advisory counts the tasks of its plan against.
 */
export function sizingForIssue(sizing: PrSizing, entry: { initiative?: string } | undefined, members: number): PrSizing {
  if (entry?.initiative === undefined) return sizing;
  const own = sizingForInitiative(sizing, entry.initiative);
  return members < 2 ? { ...own, max_criteria: sizing.max_criteria } : own;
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

/** An `area:<name>` or `area/<name>` label, which names the part of the product an issue is about. */
export const isAreaLabel = (label: string): boolean => /^area[:/]/.test(label);

/**
 * Affinity of two queue entries: the sum of `weights` for each signal they share. Scores only; it
 * never groups. `ids` are the two issue numbers, needed for the `depends_on` signal (either
 * direction). `root_cause` has no source field on a queue entry, so it contributes 0.
 */
export function affinityScore(a: QueueIssue, b: QueueIssue, weights: PrSizingWeights, ids?: [number, number]): number {
  const same = <T>(x: T | null | undefined, y: T | null | undefined): boolean => x !== undefined && x !== null && x === y;
  const paths = (i: QueueIssue): string[] => i.touch_paths ?? [];
  const areas = (i: QueueIssue): string[] => (i.labels ?? []).filter(isAreaLabel);
  let score = 0;
  if (same(a.milestone_plan_id, b.milestone_plan_id)) score += weights.milestone_plan;
  if (same(a.epic_parent, b.epic_parent)) score += weights.epic;
  if (paths(a).length > 0 && paths(b).length > 0 && touchPathsOverlap(paths(a), paths(b))) score += weights.touch_paths;
  if (same(a.milestone, b.milestone)) score += weights.forge_milestone;
  if (ids && ((a.depends_on ?? []).includes(ids[1]) || (b.depends_on ?? []).includes(ids[0]))) score += weights.depends_on;
  if (areas(a).some((l) => areas(b).includes(l))) score += weights.area_label;
  if (same(a.route?.task_type, b.route?.task_type)) score += weights.task_type;
  return score;
}
