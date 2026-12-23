import { createHash } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { readJsonFile } from './fs.ts';
import type { Receipt } from './wave-plan.ts';
import type { ChainStep, DrainWorkerStep } from './wave-shape.ts';

// The reading side of the wave receipt (`wave-plan.ts check` writes it, V-WAVE-01): the state
// write guard and the worker-return validator bind to it (V-WAVE-02). Integrity and membership
// only; freshness is the `check` command's concern, never decided here. Only types come from
// `wave-plan.ts`: the guard loads this file in most CLIs, and the planner's modules must not follow.

/** Name of the receipt `wave-plan.ts check` writes into each covered campaign dir. */
export const RECEIPT_FILE = 'wave-receipt.json';

/** The worker roles each step may be spawned as. A step outside this table is held by no role. */
const STEP_ROLES: Record<ChainStep | DrainWorkerStep, readonly string[]> = {
  router: ['router'],
  brainstorm: ['planner', 'implementer'],
  design: ['planner'],
  investigate: ['investigator'],
  research: ['investigator'],
  plan: ['planner'],
  implement: ['implementer'],
  'implement-docs': ['implementer'],
  audit: ['auditor'],
  review: ['reviewer'],
  'fix-round': ['implementer'],
  'ci-fix': ['implementer'],
  rebase: ['implementer'],
  'promote-artifact': ['implementer'],
};

/** The one definition of `receipt_id`: a hash of the inputs digest and the approved set, each unit with its step, chain and group members (`record-group` writes the members into queue.json). The writer and every verifier call it, so they cannot drift. */
export function receiptId({ inputs_digest, units, actions, held }: Pick<Receipt, 'inputs_digest' | 'units' | 'actions' | 'held'>): string {
  const approved = { units: units.map((u) => `${u.id}:${u.step ?? ''}:${(u.chain ?? []).join('>')}:${(u.members ?? []).join(',')}`).sort(), actions: actions.map((a) => `${a.id}:${a.action}`).sort(), held: held.map((h) => `${h.id}:${h.reason}`).sort() };
  return createHash('sha256').update(`${inputs_digest}\n${JSON.stringify(approved)}`).digest('hex');
}

/** Outcome of `readReceiptFile`: the verified receipt, or the reason it was refused. */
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

/**
 * The repo part of a unit key: `repo` from the campaign's `config.json`, else the folder that holds the campaign dir (as
 * `wave-plan.ts` derives it). Throws on a config that cannot be read: the folder name would match no unit of the receipt.
 */
export function campaignRepo(campaignDir: string): string {
  const configPath = path.join(campaignDir, 'config.json');
  if (fs.existsSync(configPath)) {
    const repo = (readJsonFile(configPath, configPath) as { repo?: unknown }).repo;
    if (typeof repo === 'string' && repo !== '') return repo;
  }
  return path.basename(path.dirname(campaignDir));
}

/** The unit key one issue of a campaign dir carries in `receipt`: `repo#N`, or only the unambiguous `repo@dir#N` once the receipt qualifies any unit of that repo name (two covered campaigns share it, so a bare `repo#N` could name either dir). */
export function unitKeys(campaignDir: string, issue: number | string, receipt: Pick<Receipt, 'units' | 'held'>): string[] {
  const repo = campaignRepo(campaignDir);
  const qualified = [...receipt.units, ...receipt.held].some((u) => u.id.startsWith(`${repo}@`));
  return [qualified ? `${repo}@${path.resolve(campaignDir)}#${issue}` : `${repo}#${issue}`];
}

/** True when the receipt holds a unit with this key and, when given, a `step` in its chain that `role` may be spawned for. */
export function receiptHolds(receipt: Receipt, key: string | readonly string[], role?: string, step?: string): boolean {
  const keys = typeof key === 'string' ? [key] : key;
  const unit = receipt.units.find((u) => keys.includes(u.id));
  if (!unit) return false;
  const steps = unitSteps(unit);
  if (step !== undefined && !steps.includes(step)) return false;
  if (role === undefined) return true;
  return (step === undefined ? steps : [step]).some((s) => stepRoles(s).includes(role));
}

const stepRoles = (step: string): readonly string[] => STEP_ROLES[step as ChainStep | DrainWorkerStep] ?? [];

const unitSteps = (unit: Receipt['units'][number]): string[] => [...new Set([unit.step, ...(unit.chain ?? [])].filter((s): s is string => typeof s === 'string'))];

/** Roles spawned through `wave-plan.ts check` for every unit; router and hunter returns are never receipt-bound. */
const ALWAYS_BOUND_ROLES: readonly string[] = ['planner', 'implementer', 'reviewer'];

/** Whether a worker return for `role` is judged against the receipt: planner, implementer and reviewer always; investigator only when the issue's unit chain holds `investigate` or `research` (an escalation investigator spawned outside a wave is not bound); router and hunter never. */
export function receiptBindsRole(receipt: Receipt, keys: readonly string[], role: string): boolean {
  if (ALWAYS_BOUND_ROLES.includes(role)) return true;
  if (role !== 'investigator') return false;
  const unit = receipt.units.find((u) => keys.includes(u.id));
  return unit !== undefined && unitSteps(unit).some((s) => s === 'investigate' || s === 'research');
}

/** Whether a return for `role` can be bound at all, before any receipt is read: false for router and hunter. */
export const roleMayBeBound = (role: string): boolean => ALWAYS_BOUND_ROLES.includes(role) || role === 'investigator';
