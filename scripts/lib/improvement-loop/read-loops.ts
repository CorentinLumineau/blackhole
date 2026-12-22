import * as fs from 'fs';
import * as path from 'path';
import { appendedEntries, type LedgerEntry } from './ledger.ts';
import { LEDGER_DIR, LOOPS_DIR, parseLoopManifest, type LoopManifest } from './manifest.ts';

/** One loop as the checkout holds it: its manifest and every attempt of its ledger. */
export type Loop = { manifest: LoopManifest; entries: LedgerEntry[] };

export const ledgerPath = (root: string, id: string): string => path.join(root, LEDGER_DIR, `${id}.jsonl`);
export const readText = (file: string): string => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '');
/** The parsed file, or null for text that is not JSON: the manifest check then says so. */
const readJson = (file: string): unknown => {
  try {
    return JSON.parse(readText(file));
  } catch {
    return null;
  }
};

/**
 * Every loop declared under `root`; one with a broken manifest or ledger is named in `invalid` and left out.
 * `unread` holds those whose manifest is sound, without attempts: which initiative they belong to is still known.
 */
export function readLoops(root: string): { loops: Loop[]; invalid: Array<{ id: string; reason: string }>; unread: Loop[] } {
  const dir = path.join(root, LOOPS_DIR);
  const ids = (fs.existsSync(dir) ? fs.readdirSync(dir) : []).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).sort();
  const invalid: Array<{ id: string; reason: string }> = [];
  const unread: Loop[] = [];
  const loops = ids.flatMap((id) => {
    const parsed = parseLoopManifest(readJson(path.join(dir, `${id}.json`)), id);
    const ledger = appendedEntries('', readText(ledgerPath(root, id)), id);
    const errors = [...parsed.errors, ...ledger.errors];
    if (parsed.manifest && !errors.length) return [{ manifest: parsed.manifest, entries: ledger.entries }];
    if (parsed.manifest) unread.push({ manifest: parsed.manifest, entries: [] });
    invalid.push({ id, reason: `invalid: ${errors.join('; ')}` });
    return [];
  });
  return { loops, invalid, unread };
}
