import * as path from 'path';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { writeJsonAtomic } from './lib/fs.ts';
import { baselineFromRows, buildRows, collectTags, formatRows } from './lib/e2e/coverage.ts';
import { BASELINE_REL, loadInventory, loadScenarios } from './lib/e2e/coverage-inputs.ts';

// `bun run scripts/e2e-inventory.ts` prints the units x tiers coverage matrix, one line per row
// and never an overall percentage (ADR-053). `--write-baseline` rewrites e2e/coverage-baseline.json
// from the current uncovered units. Catalog and tag grammar: e2e/behaviours.md.

const USAGE = 'Usage: bun run scripts/e2e-inventory.ts [--write-baseline]';
const root = path.resolve(import.meta.dirname, '..');

const flags = parseFlags(process.argv.slice(2));
const unknown = unknownFlagKeys(flags, ['write-baseline']);
if (unknown.length) {
  console.error(`Unknown flag(s): ${unknown.join(', ')}\n${USAGE}`);
  process.exit(2);
}

const { tags, spawned } = collectTags(loadScenarios(root));
const rows = buildRows(loadInventory(root), tags, spawned);
for (const line of formatRows(rows)) console.log(line);

if (flags['write-baseline']) {
  writeJsonAtomic(path.join(root, BASELINE_REL), baselineFromRows(rows));
  console.log(`wrote ${BASELINE_REL}`);
}
