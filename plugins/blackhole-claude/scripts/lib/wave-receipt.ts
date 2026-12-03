import * as fs from 'fs';
import * as path from 'path';
import { readJsonFile } from './fs.ts';
import { receiptId, type Receipt } from './wave-plan.ts';

// The reading side of the wave receipt (`wave-plan.ts check` writes it, V-WAVE-01): the state
// write guard and the worker-return validator bind to it (V-WAVE-02). Integrity and membership
// only; freshness is the `check` command's concern, never decided here.

export const RECEIPT_FILE = 'wave-receipt.json';

/** The worker roles each step may be spawned as. A step outside this table is held by no role. */
const STEP_ROLES: Record<string, readonly string[]> = {
  brainstorm: ['planner', 'implementer'],
  design: ['planner'],
  investigate: ['investigator'],
  research: ['investigator'],
  plan: ['planner'],
  implement: ['implementer'],
  'implement-docs': ['implementer'],
  review: ['reviewer'],
  'fix-round': ['implementer'],
  'ci-fix': ['implementer'],
  rebase: ['implementer'],
  'promote-artifact': ['implementer'],
};

export type ReadReceiptResult = { ok: true; receipt: Receipt } | { ok: false; reason: string };

/** Reads a receipt and refuses an absent file, unparseable JSON, a missing field, or a stored `receipt_id` that differs from the recomputed one (an edited receipt). */
export function readReceiptFile(file: string): ReadReceiptResult {
  if (!fs.existsSync(file)) return { ok: false, reason: `no wave receipt at ${file}` };
  let parsed: unknown;
  try {
    parsed = readJsonFile(file, file);
  } catch (error) {
    return { ok: false, reason: `wave receipt is not valid JSON: ${error instanceof Error ? error.message : String(error)}` };
  }
  const r = parsed as Partial<Receipt> | null;
  const shaped =
    typeof r === 'object' && r !== null && typeof r.receipt_id === 'string' && typeof r.inputs_digest === 'string' && Array.isArray(r.units) && Array.isArray(r.actions) && Array.isArray(r.held);
  if (!shaped) return { ok: false, reason: `wave receipt ${file} lacks receipt_id, inputs_digest, units, actions or held` };
  const receipt = r as Receipt;
  if (receiptId(receipt) !== receipt.receipt_id) return { ok: false, reason: `wave receipt ${file}: receipt_id does not match its digest and approved set` };
  return { ok: true, receipt };
}

/** The repo part of a unit key: `repo` from the campaign's `config.json`, else the folder that holds the campaign dir (as `wave-plan.ts` derives it). */
export function campaignRepo(campaignDir: string): string {
  const configPath = path.join(campaignDir, 'config.json');
  if (fs.existsSync(configPath)) {
    try {
      const repo = (readJsonFile(configPath, configPath) as { repo?: unknown }).repo;
      if (typeof repo === 'string' && repo !== '') return repo;
    } catch {
      // An unreadable config falls back to the folder name, like a missing one.
    }
  }
  return path.basename(path.dirname(campaignDir));
}

/** The unit keys one issue of a campaign dir can carry in a receipt: `repo#N`, or `repo@dir#N` when two covered campaigns share a repo name. */
export function unitKeys(campaignDir: string, issue: number | string): string[] {
  const repo = campaignRepo(campaignDir);
  return [`${repo}#${issue}`, `${repo}@${path.resolve(campaignDir)}#${issue}`];
}

/** True when the receipt holds a unit with this key and, when given, a `step` in its chain that `role` may be spawned for. */
export function receiptHolds(receipt: Receipt, key: string | readonly string[], role?: string, step?: string): boolean {
  const keys = typeof key === 'string' ? [key] : key;
  const unit = receipt.units.find((u) => keys.includes(u.id));
  if (!unit) return false;
  const steps = [...new Set([unit.step, ...(unit.chain ?? [])].filter((s): s is string => typeof s === 'string'))];
  if (step !== undefined && !steps.includes(step)) return false;
  if (role === undefined) return true;
  return (step === undefined ? steps : [step]).some((s) => STEP_ROLES[s]?.includes(role));
}
