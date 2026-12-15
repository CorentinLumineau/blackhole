import * as path from 'path';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { readJsonFile, writeJsonAtomic } from './lib/fs.ts';
import { baselineFromRows, baselineGrowth, buildRows, collectTags, formatRows, type Baseline } from './lib/e2e/coverage.ts';
import { BASELINE_REL, loadBaseline, loadInventory, loadScenarios } from './lib/e2e/coverage-inputs.ts';
import { formatFailure, proveFalsifiable, type FalsifiabilityOptions } from './lib/e2e/falsifiable.ts';

// `bun run scripts/e2e-inventory.ts` prints the units x tiers coverage matrix, one line per row
// and never an overall percentage (ADR-053). `--write-baseline` rewrites e2e/coverage-baseline.json
// from the current uncovered units; `--baseline-growth <file>` exits 1 naming each entry the
// committed baseline added over the base branch's (used by scripts/pr-lint.sh); `--prove-falsifiable`
// perturbs each tagged assertion's golden (or inverts its expectation) and exits 1 naming every
// assertion that still passes. Catalog and tag grammar: e2e/behaviours.md.

const USAGE =
  'Usage: bun run scripts/e2e-inventory.ts [--write-baseline | --baseline-growth <base-baseline.json> | --prove-falsifiable]';
const REPO_ROOT = path.resolve(import.meta.dirname, '..');

export const runCli = async (
  argv: string[],
  root: string = REPO_ROOT,
  falsifiableOptions?: FalsifiabilityOptions,
): Promise<number> => {
  const flags = parseFlags(argv);
  const modeKeys = ['write-baseline', 'baseline-growth', 'prove-falsifiable'] as const;
  const unknown = unknownFlagKeys(flags, [...modeKeys]);
  if (unknown.length) {
    console.error(`Unknown flag(s): ${unknown.join(', ')}\n${USAGE}`);
    return 2;
  }
  const activeModes = modeKeys.filter((k) => flags[k] !== undefined);
  if (activeModes.length > 1) {
    console.error(`Conflicting flags: ${activeModes.map((k) => `--${k}`).join(', ')}\n${USAGE}`);
    return 2;
  }

  if (flags['prove-falsifiable'] !== undefined) {
    if (flags['prove-falsifiable'] !== true) {
      console.error(`--prove-falsifiable takes no value\n${USAGE}`);
      return 2;
    }
    const report = await proveFalsifiable(root, falsifiableOptions);
    if (report.failures.length > 0) {
      for (const failure of report.failures) console.error(formatFailure(failure));
      return 1;
    }
    console.log(`falsifiable: ${report.checkedAssertions} assertion(s), ${report.checkedTags} tag(s) verified`);
    return 0;
  }

  if (flags['baseline-growth'] !== undefined) {
    if (typeof flags['baseline-growth'] !== 'string') {
      console.error(`--baseline-growth needs a file path\n${USAGE}`);
      return 2;
    }
    const base = readJsonFile(flags['baseline-growth'], 'base baseline') as Baseline;
    const grown = baselineGrowth(base, loadBaseline(root));
    if (grown.length) console.error(grown.join('; '));
    return grown.length ? 1 : 0;
  }

  if (flags['write-baseline'] !== undefined && flags['write-baseline'] !== true) {
    console.error(`--write-baseline takes no value\n${USAGE}`);
    return 2;
  }

  const { tags, spawned } = collectTags(loadScenarios(root));
  const rows = buildRows(loadInventory(root), tags, spawned);
  for (const line of formatRows(rows)) console.log(line);

  if (flags['write-baseline'] === true) {
    writeJsonAtomic(path.join(root, BASELINE_REL), baselineFromRows(rows));
    console.log(`wrote ${BASELINE_REL}`);
  }
  return 0;
};

if (import.meta.main) process.exit(await runCli(process.argv.slice(2)));
