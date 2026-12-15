import * as path from 'path';
import * as fs from 'fs';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { writeJsonAtomic } from './lib/fs.ts';
import type { Baseline } from './lib/e2e/coverage.ts';
import { baselineFromRows, baselineGrowth, buildRows, collectTags, formatRows } from './lib/e2e/coverage.ts';
import { BASELINE_REL, loadBaseline, loadInventory, loadScenarios } from './lib/e2e/coverage-inputs.ts';

// `bun run scripts/e2e-inventory.ts` prints the units x tiers coverage matrix, one line per row
// and never an overall percentage (ADR-053). `--write-baseline` rewrites e2e/coverage-baseline.json
// from the current uncovered units; `--baseline-growth <file>` exits 1 naming each entry the
// committed baseline added over the base branch's (used by scripts/pr-lint.sh). Catalog and tag grammar: e2e/behaviours.md.

const USAGE = 'Usage: bun run scripts/e2e-inventory.ts [--write-baseline | --baseline-growth <base-baseline.json>]';
const root = path.resolve(import.meta.dirname, '..');

const flags = parseFlags(process.argv.slice(2));
const unknown = unknownFlagKeys(flags, ['write-baseline', 'baseline-growth']);
if (unknown.length) {
  console.error(`Unknown flag(s): ${unknown.join(', ')}\n${USAGE}`);
  process.exit(2);
}

if (typeof flags['baseline-growth'] === 'string') {
  const base = JSON.parse(fs.readFileSync(flags['baseline-growth'], 'utf8')) as Baseline;
  const grown = baselineGrowth(base, loadBaseline(root));
  if (grown.length) console.error(grown.join('; '));
  process.exit(grown.length ? 1 : 0);
}

const { tags, spawned } = collectTags(loadScenarios(root));
const rows = buildRows(loadInventory(root), tags, spawned);
for (const line of formatRows(rows)) console.log(line);

if (flags['write-baseline', 'baseline-growth']) {
  writeJsonAtomic(path.join(root, BASELINE_REL), baselineFromRows(rows));
  console.log(`wrote ${BASELINE_REL}`);
}
