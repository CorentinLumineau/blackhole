import { describe, expect, it } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { VCODE_TABLE_ROW_COUNT } from '../build/facts.ts';
import {
  COVERAGE_MAP_PATH,
  INVENTORY_JSON_PATH,
  VCODES_PATH,
  checkInventoryDrift,
  extractVcodeInventoryRows,
  generateInventory,
  writeInventory,
} from './enforcement-inventory.ts';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..');

function withTempRepo(fn: (dir: string) => void): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bh-eval-inv-'));
  try {
    fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe('enforcement-inventory', () => {
  it('extracts all V-code rows from src/references/blackhole-vcodes.md', () => {
    const rows = extractVcodeInventoryRows(REPO_ROOT);
    expect(rows.length).toBe(VCODE_TABLE_ROW_COUNT);
    for (const r of rows) {
      expect(r.id.startsWith('V-')).toBe(true);
      expect(r.class).toBe('v-code');
      expect(r.source).toBe(VCODES_PATH);
      expect(r.severity === 'BLOCK' || r.severity === 'WARN').toBe(true);
      expect(r.codes.length).toBeGreaterThanOrEqual(1);
    }
  });

  it('committed documentation/reference/enforcement-inventory.json has zero drift', () => {
    const drift = checkInventoryDrift(REPO_ROOT);
    expect(drift).toEqual({ ok: true, missing: false, added: [], removed: [], changed: [] });
  });

  it('detects added, removed, and changed V-code rows as drift', () => {
    withTempRepo((dir) => {
      const vcodesAbs = path.join(dir, VCODES_PATH);
      fs.mkdirSync(path.dirname(vcodesAbs), { recursive: true });
      fs.writeFileSync(
        vcodesAbs,
        [
          '| Code | Rule | Severity | Enforcement site |',
          '|---|---|---|---|',
          '| V-ALPHA-01 | First rule | BLOCK | `scripts/verify.ts` |',
          '| V-BETA-01 | Second rule | WARN | `src/agents/reviewer.md` |',
          '',
        ].join('\n'),
        'utf-8',
      );
      const mapAbs = path.join(dir, COVERAGE_MAP_PATH);
      fs.mkdirSync(path.dirname(mapAbs), { recursive: true });
      fs.writeFileSync(
        mapAbs,
        JSON.stringify({
          schema: 1,
          rows: {
            'V-ALPHA-01': { tests: [{ file: 'scripts/a.test.ts', strength: 'row', kind: 'registration' }] },
            'V-BETA-01': { exemption: { kind: 'pending-fixture', reason: 'todo' } },
          },
        }),
        'utf-8',
      );

      const inv = writeInventory(dir);
      expect(inv.counts['v-code']).toEqual({ rows: 2, proven: 1, exempt: 1, unmapped: 0 });
      expect(checkInventoryDrift(dir).ok).toBe(true);

      // Modify V-BETA-01, remove V-ALPHA-01, add V-GAMMA-01
      fs.writeFileSync(
        vcodesAbs,
        [
          '| Code | Rule | Severity | Enforcement site |',
          '|---|---|---|---|',
          '| V-BETA-01 | Updated second rule | BLOCK | `src/agents/reviewer.md` |',
          '| V-GAMMA-01 | Brand new rule | WARN | `src/agents/reviewer.md` |',
          '',
        ].join('\n'),
        'utf-8',
      );
      const drift = checkInventoryDrift(dir);
      expect(drift.ok).toBe(false);
      expect(drift.added).toEqual(['V-GAMMA-01']);
      expect(drift.removed).toEqual(['V-ALPHA-01']);
      expect(drift.changed).toEqual(['V-BETA-01']);
    });
  });

  it('ignores pure line-number shifts in blackhole-vcodes.md', () => {
    withTempRepo((dir) => {
      const vcodesAbs = path.join(dir, VCODES_PATH);
      fs.mkdirSync(path.dirname(vcodesAbs), { recursive: true });
      fs.writeFileSync(
        vcodesAbs,
        [
          '| Code | Rule | Severity | Enforcement site |',
          '|---|---|---|---|',
          '| V-SHIFT-01 | Stable rule | BLOCK | `scripts/verify.ts` |',
          '',
        ].join('\n'),
        'utf-8',
      );
      writeInventory(dir);
      expect(fs.existsSync(path.join(dir, INVENTORY_JSON_PATH))).toBe(true);

      // Prepend blank lines and prose above the table
      fs.writeFileSync(
        vcodesAbs,
        [
          '# Heading',
          '',
          'Extra intro line',
          '',
          '| Code | Rule | Severity | Enforcement site |',
          '|---|---|---|---|',
          '| V-SHIFT-01 | Stable rule | BLOCK | `scripts/verify.ts` |',
          '',
        ].join('\n'),
        'utf-8',
      );
      expect(generateInventory(dir).rows[0].line).toBe(7);
      expect(checkInventoryDrift(dir).ok).toBe(true);
    });
  });
});
