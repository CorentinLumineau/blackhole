import * as path from 'path';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import {
  INVENTORY_JSON_PATH,
  REGENERATE_COMMAND,
  checkInventoryDrift,
  writeInventory,
} from './lib/eval/enforcement-inventory.ts';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const USAGE = 'Usage: bun run eval:inventory [--check] [--repo-root <dir>]';

export function runCli(argv: string[]): number {
  const flags = parseFlags(argv);
  const unknown = unknownFlagKeys(flags, ['check', 'repo-root']);
  if (unknown.length > 0) {
    console.error(`Unknown flag(s): ${unknown.join(', ')}\n${USAGE}`);
    return 2;
  }
  const repoRoot = typeof flags['repo-root'] === 'string' ? path.resolve(flags['repo-root']) : REPO_ROOT;

  if (flags.check === true) {
    const drift = checkInventoryDrift(repoRoot);
    if (drift.ok) {
      console.log(`${INVENTORY_JSON_PATH} is up to date`);
      return 0;
    }
    if (drift.missing) {
      console.error(`${INVENTORY_JSON_PATH} is missing; run: ${REGENERATE_COMMAND}`);
      return 1;
    }
    const parts: string[] = [];
    if (drift.added.length) parts.push(`added: ${drift.added.join(', ')}`);
    if (drift.removed.length) parts.push(`removed: ${drift.removed.join(', ')}`);
    if (drift.changed.length) parts.push(`changed: ${drift.changed.join(', ')}`);
    console.error(`${INVENTORY_JSON_PATH} drifted (${parts.join('; ')}); run: ${REGENERATE_COMMAND}`);
    return 1;
  }

  const inv = writeInventory(repoRoot);
  const c = inv.counts['v-code'];
  console.log(
    `wrote ${INVENTORY_JSON_PATH}: ${c.rows} rows (${c.proven} proven, ${c.exempt} exempt, ${c.unmapped} unmapped)`,
  );
  return 0;
}

if (import.meta.main) {
  process.exit(runCli(process.argv.slice(2)));
}
