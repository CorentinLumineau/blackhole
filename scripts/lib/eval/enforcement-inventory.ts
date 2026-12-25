import * as fs from 'fs';
import * as path from 'path';
import { expandVcodeTableKey, parseVcodeTableRows } from '../check-common.ts';
import { readJsonFile } from '../fs.ts';
import {
  type CoverageMap,
  type InventoryDocument,
  type InventoryRow,
  type RowExemption,
  type TestCitation,
  FixtureError,
} from './types.ts';

export const VCODES_PATH = 'src/references/blackhole-vcodes.md';
export const INVENTORY_JSON_PATH = 'documentation/reference/enforcement-inventory.json';
export const COVERAGE_MAP_PATH = 'fixtures/evals/coverage-map.json';
export const EXEMPTION_BUDGET_PATH = 'fixtures/evals/exemption-budget.json';
export const REGENERATE_COMMAND = 'bun run eval:inventory';
const MAX_EXPECTED = 240;

const cleanText = (s: string): string =>
  s
    .replace(/\*\*|`/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();

const truncate = (s: string): string => (s.length > MAX_EXPECTED ? s.slice(0, MAX_EXPECTED) : s);

function isScriptEnforcedSite(site: string): boolean {
  return /\bscripts\//.test(site);
}

/**
 * Extracts all 145 V-code rows from `src/references/blackhole-vcodes.md` using `parseVcodeTableRows`
 * and `expandVcodeTableKey` from `scripts/lib/check-common.ts`.
 */
export function extractVcodeInventoryRows(repoRoot: string): Omit<InventoryRow, 'tests' | 'exemption' | 'knownFailure'>[] {
  const abs = path.join(repoRoot, VCODES_PATH);
  if (!fs.existsSync(abs)) {
    throw new FixtureError(`unreadable V-code catalog: ${VCODES_PATH} does not exist`);
  }
  const content = fs.readFileSync(abs, 'utf-8');
  const parsedRows = parseVcodeTableRows(content);
  const lines = content.split('\n');

  // Map each parsed row to its rule text and 1-indexed line number
  const rowMeta = new Map<string, { line: number; rule: string }>();
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (!trimmed.startsWith('|')) continue;
    const cells = lines[i].split('|').map((c) => c.trim());
    if (cells.length < 6) continue;
    const code = cells[1];
    if (!code.startsWith('V-')) continue;
    if (!rowMeta.has(code)) {
      rowMeta.set(code, { line: i + 1, rule: cells[2] });
    }
  }

  const seen = new Set<string>();
  return parsedRows.map((r) => {
    if (seen.has(r.code)) {
      throw new FixtureError(`${VCODES_PATH}: duplicate V-code row "${r.code}"`);
    }
    seen.add(r.code);
    if (r.severity !== 'BLOCK' && r.severity !== 'WARN') {
      throw new FixtureError(`${VCODES_PATH}: ${r.code} has severity "${r.severity}", expected BLOCK or WARN`);
    }
    const meta = rowMeta.get(r.code) ?? { line: 0, rule: '' };
    const codes = expandVcodeTableKey(r.code);
    const tier: 0 | 1 = isScriptEnforcedSite(r.site) ? 0 : 1;
    return {
      id: r.code,
      codes: codes.length > 0 ? codes : [r.code],
      class: 'v-code' as const,
      source: VCODES_PATH,
      line: meta.line,
      expected: truncate(cleanText(meta.rule)),
      severity: r.severity,
      site: cleanText(r.site),
      tier,
    };
  });
}

export function loadCoverageMap(repoRoot: string): CoverageMap {
  const abs = path.join(repoRoot, COVERAGE_MAP_PATH);
  if (!fs.existsSync(abs)) {
    return { schema: 1, rows: {} };
  }
  const parsed = readJsonFile(abs, COVERAGE_MAP_PATH) as CoverageMap;
  if (!parsed || typeof parsed !== 'object' || !parsed.rows || typeof parsed.rows !== 'object') {
    throw new FixtureError(`${COVERAGE_MAP_PATH}: expected { schema: 1, rows: { ... } }`);
  }
  return parsed;
}

export function generateInventory(repoRoot: string): InventoryDocument {
  const baseRows = extractVcodeInventoryRows(repoRoot);
  const map = loadCoverageMap(repoRoot);

  let proven = 0;
  let exempt = 0;
  let unmapped = 0;

  const rows: InventoryRow[] = baseRows.map((base) => {
    const entry = map.rows[base.id];
    const tests: TestCitation[] = entry?.tests ? [...entry.tests] : [];
    const exemption: RowExemption | null = entry?.exemption ?? null;
    const knownFailure: string | null = entry?.knownFailure ?? null;

    const hasRowProof = tests.some((t) => t.strength === 'row');
    if (hasRowProof) proven += 1;
    else if (exemption) exempt += 1;
    else unmapped += 1;

    return {
      ...base,
      tests,
      exemption,
      knownFailure,
    };
  });

  return {
    schema: 1,
    generatedBy: 'scripts/lib/eval/enforcement-inventory.ts',
    counts: {
      'v-code': {
        rows: rows.length,
        proven,
        exempt,
        unmapped,
      },
    },
    rows,
  };
}

export function renderInventoryJson(inv: InventoryDocument): string {
  return `${JSON.stringify(inv, null, 2)}\n`;
}

export function writeInventory(repoRoot: string): InventoryDocument {
  const inv = generateInventory(repoRoot);
  const dest = path.join(repoRoot, INVENTORY_JSON_PATH);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const tmp = `${dest}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, renderInventoryJson(inv), 'utf-8');
  fs.renameSync(tmp, dest);
  return inv;
}

/** Excludes `line` from drift comparison so unrelated line shifts in prose don't force regeneration. */
const stripLine = (row: InventoryRow): Omit<InventoryRow, 'line'> => {
  const { line: _ignored, ...rest } = row;
  return rest;
};

export interface InventoryDriftResult {
  ok: boolean;
  missing: boolean;
  added: string[];
  removed: string[];
  changed: string[];
}

export function checkInventoryDrift(repoRoot: string, fresh?: InventoryDocument): InventoryDriftResult {
  const committedPath = path.join(repoRoot, INVENTORY_JSON_PATH);
  if (!fs.existsSync(committedPath)) {
    return { ok: false, missing: true, added: [], removed: [], changed: [] };
  }
  const committed = readJsonFile(committedPath, INVENTORY_JSON_PATH) as InventoryDocument;
  const current = fresh ?? generateInventory(repoRoot);

  const oldById = new Map((committed.rows ?? []).map((r) => [r.id, r]));
  const newById = new Map(current.rows.map((r) => [r.id, r]));

  const added = current.rows.filter((r) => !oldById.has(r.id)).map((r) => r.id);
  const removed = (committed.rows ?? []).filter((r) => !newById.has(r.id)).map((r) => r.id);
  const changed = current.rows
    .filter((r) => oldById.has(r.id) && JSON.stringify(stripLine(oldById.get(r.id)!)) !== JSON.stringify(stripLine(r)))
    .map((r) => r.id);

  return {
    ok: added.length === 0 && removed.length === 0 && changed.length === 0,
    missing: false,
    added,
    removed,
    changed,
  };
}
