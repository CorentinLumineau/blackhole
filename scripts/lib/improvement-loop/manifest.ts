import { createHash } from 'crypto';

// `.blackhole/loops/<id>.json`: one KPI an improvement loop drives (field contract: improvement-loop.md).

export const LOOPS_DIR = '.blackhole/loops';
export const LEDGER_DIR = '.blackhole/metrics';

export type LoopManifest = {
  id: string;
  metric_cmd: string;
  /** Prepares a clean worktree (dependencies) before `metric_cmd` and `guard_cmds` run in it. */
  setup_cmd?: string;
  direction: 'lower' | 'higher';
  /** Absolute, or a percentage of the `before` value (`"5%"`). */
  min_delta: number | string;
  runs: number;
  guard_cmds: string[];
  guard_metrics: string[];
  /** Files that implement `metric_cmd` and `guard_cmds`: a change that claims an improvement may not edit them. */
  metric_paths: string[];
  max_budget: { attempts: number; minutes: number };
  initiative: { id: string; milestone: string };
  scope_version: number;
};

const ID = /^[a-z0-9][a-z0-9-]*$/;
const PERCENT = /^\d+(?:\.\d+)?%$/;

const isText = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';
const isTextList = (v: unknown): boolean => Array.isArray(v) && v.every(isText);
const isCount = (v: unknown): boolean => Number.isInteger(v) && (v as number) >= 1;
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

const FIELDS: Record<keyof LoopManifest, { ok: (v: unknown) => boolean; expected: string }> = {
  id: { ok: (v) => isText(v) && ID.test(v), expected: 'lower-case letters, digits and dashes' },
  metric_cmd: { ok: isText, expected: 'a non-empty command' },
  setup_cmd: { ok: (v) => v === undefined || isText(v), expected: 'a non-empty command, or absent' },
  direction: { ok: (v) => v === 'lower' || v === 'higher', expected: '"lower" or "higher"' },
  min_delta: {
    ok: (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0) || (typeof v === 'string' && PERCENT.test(v) && parseFloat(v) > 0),
    expected: 'a number above 0, or a percentage such as "5%"',
  },
  runs: { ok: (v) => isCount(v) && (v as number) % 2 === 1, expected: 'an odd integer (1 for an exact count, 3 or more for a timing)' },
  guard_cmds: { ok: isTextList, expected: 'a list of commands' },
  guard_metrics: { ok: isTextList, expected: 'a list of loop ids' },
  metric_paths: {
    ok: (v) => isTextList(v) && (v as string[]).every((g) => !/^\.{0,2}\//.test(g)),
    expected: 'a list of globs from the repo root, with no leading ./ or / ([] when no file in this repo implements metric_cmd)',
  },
  max_budget: { ok: (v) => isRecord(v) && isCount(v.attempts) && isCount(v.minutes), expected: '{ attempts, minutes }, both at least 1' },
  initiative: { ok: (v) => isRecord(v) && isText(v.id) && isText(v.milestone), expected: '{ id, milestone }' },
  scope_version: { ok: isCount, expected: 'an integer of at least 1' },
};

/** The manifest in `raw`, or every reason it is refused. `file` is the stem it was read from, which `id` must equal. */
export function parseLoopManifest(raw: unknown, file: string): { manifest: LoopManifest; errors: [] } | { manifest: null; errors: string[] } {
  if (!isRecord(raw)) return { manifest: null, errors: [`${file}: not a JSON object`] };
  const errors = Object.entries(FIELDS)
    .filter(([key, field]) => !field.ok(raw[key]))
    .map(([key, field]) => `${file}: ${key} must be ${field.expected}`);
  errors.push(...Object.keys(raw).filter((k) => !Object.hasOwn(FIELDS, k)).map((k) => `${file}: unknown field ${k}`));
  if (raw.id !== file) errors.push(`${file}: id must equal the file name`);
  if (Array.isArray(raw.guard_metrics) && raw.guard_metrics.includes(raw.id)) errors.push(`${file}: guard_metrics names the loop itself`);
  return errors.length ? { manifest: null, errors } : { manifest: raw as LoopManifest, errors: [] };
}

/** Ties a ledger line to the exact command that produced its numbers. */
export const commandHash = (metricCmd: string): string => createHash('sha256').update(metricCmd).digest('hex');
