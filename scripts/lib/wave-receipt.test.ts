import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from './fs.ts';
import { receiptId, type Receipt } from './wave-plan.ts';
import { campaignRepo, readReceiptFile, receiptHolds, unitKeys } from './wave-receipt.ts';

const unit = (id: string, step: string, chain: string[]) => ({ id, step, chain });
const build = (units: Receipt['units']): Receipt => {
  const body = { inputs_digest: 'digest', units, actions: [], held: [{ id: 'acme#9', reason: 'clarify-pending' }] };
  return { ...body, receipt_id: receiptId(body), slots: { slots: 4, test_slots: 1, light_only: false }, at: '2026-12-04T00:00:00.000Z' };
};

const readBack = (receipt: unknown, name = 'wave-receipt.json') => {
  const dir = makeTempDir('wave-receipt');
  try {
    const file = path.join(dir, name);
    fs.writeFileSync(file, typeof receipt === 'string' ? receipt : JSON.stringify(receipt));
    return readReceiptFile(file);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};

describe('readReceiptFile', () => {
  test('reads a receipt whose id matches its digest and approved set', () => {
    const receipt = build([unit('acme#1', 'implement', ['implement', 'review'])]);
    expect(readBack(receipt)).toEqual({ ok: true, receipt });
  });

  test('an absent file names the path', () => {
    const dir = makeTempDir('wave-receipt-absent');
    try {
      const result = readReceiptFile(path.join(dir, 'wave-receipt.json'));
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toContain('no wave receipt at');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('malformed JSON is refused', () => {
    const result = readBack('{not json');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain('not valid JSON');
  });

  test('a missing field is refused', () => {
    const partial: Partial<Receipt> = build([]);
    delete partial.units;
    const result = readBack(partial);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain('lacks');
  });

  test('an edited unit step or chain changes the recomputed id and is refused', () => {
    const receipt = build([unit('acme#1', 'review', ['review'])]);
    for (const edited of [
      { ...receipt, units: [unit('acme#1', 'implement', ['review'])] },
      { ...receipt, units: [unit('acme#1', 'review', ['plan', 'implement', 'review'])] },
    ]) {
      const result = readBack(edited);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toContain('receipt_id does not match');
    }
  });

  test('edited group members change the recomputed id and are refused', () => {
    const receipt = build([{ ...unit('acme#1', 'implement', ['implement']), members: [1, 2] }]);
    expect(readBack(receipt).ok).toBe(true);
    for (const members of [[1, 2, 3], [1], undefined]) {
      const { members: _dropped, ...bare } = receipt.units[0];
      const result = readBack({ ...receipt, units: [members ? { ...bare, members } : bare] });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toContain('receipt_id does not match');
    }
  });

  test('a receipt without a quoted instruction keeps the id it always had', () => {
    expect(build([unit('acme#1', 'implement', ['implement', 'review'])]).receipt_id).toBe('16a35928c833114503a3fc288c8218ab6b07c5eb5f9fbad5b5dd8f2be1dd948c');
  });

  test('an edited or removed instruction changes the recomputed id and is refused', () => {
    const body = { inputs_digest: 'digest', units: [], actions: [], held: [{ id: 'acme#9', reason: 'owner-instruction', ref: '2026-12-30 Leave issue 9' }] };
    const receipt = { ...body, receipt_id: receiptId(body), slots: { slots: 4, test_slots: 1, light_only: false }, at: '2026-12-30T00:00:00.000Z' };
    expect(readBack(receipt).ok).toBe(true);
    for (const ref of ['2026-12-30 Leave issue 9 and 10', undefined]) {
      const result = readBack({ ...receipt, held: [{ id: 'acme#9', reason: 'owner-instruction', ref }] });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toContain('receipt_id does not match');
    }
  });

  test('an edited approved set or an edited digest changes the recomputed id and is refused', () => {
    const receipt = build([unit('acme#1', 'implement', ['implement'])]);
    for (const edited of [
      { ...receipt, units: [...receipt.units, unit('acme#2', 'implement', ['implement'])] },
      { ...receipt, held: [] },
      { ...receipt, inputs_digest: 'other' },
    ]) {
      const result = readBack(edited);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toContain('receipt_id does not match its digest and approved set');
    }
  });
});

describe('receiptHolds', () => {
  const receipt = build([unit('acme#1', 'plan', ['plan', 'implement', 'review']), unit('acme#2', 'review', ['review'])]);

  test('holds a unit by key, with or without a role', () => {
    expect(receiptHolds(receipt, 'acme#1')).toBe(true);
    expect(receiptHolds(receipt, 'acme#3')).toBe(false);
    expect(receiptHolds(receipt, ['acme@/x#1', 'acme#2'])).toBe(true);
  });

  test('a role must be one the unit chain can spawn', () => {
    expect(receiptHolds(receipt, 'acme#1', 'planner')).toBe(true);
    expect(receiptHolds(receipt, 'acme#1', 'implementer')).toBe(true);
    expect(receiptHolds(receipt, 'acme#2', 'implementer')).toBe(false);
    expect(receiptHolds(receipt, 'acme#2', 'reviewer')).toBe(true);
  });

  test('a step must be in the chain and the role must match that step', () => {
    expect(receiptHolds(receipt, 'acme#1', 'implementer', 'implement')).toBe(true);
    expect(receiptHolds(receipt, 'acme#1', 'planner', 'implement')).toBe(false);
    expect(receiptHolds(receipt, 'acme#2', 'implementer', 'implement')).toBe(false);
  });
});

describe('unit keys', () => {
  test('the repo is config.repo, else the folder holding the campaign dir', () => {
    const root = makeTempDir('wave-receipt-keys');
    try {
      const withConfig = path.join(root, 'a', '.blackhole');
      const without = path.join(root, 'b', '.blackhole');
      fs.mkdirSync(withConfig, { recursive: true });
      fs.mkdirSync(without, { recursive: true });
      fs.writeFileSync(path.join(withConfig, 'config.json'), JSON.stringify({ repo: 'o/a' }));
      expect(campaignRepo(withConfig)).toBe('o/a');
      expect(campaignRepo(without)).toBe('b');
      const torn = path.join(root, 'c', '.blackhole');
      fs.mkdirSync(torn, { recursive: true });
      fs.writeFileSync(path.join(torn, 'config.json'), '{not json');
      expect(() => campaignRepo(torn)).toThrow('config.json');
      const plain = build([unit('o/a#7', 'implement', ['implement'])]);
      expect(unitKeys(withConfig, 7, plain)).toEqual(['o/a#7']);
      expect(unitKeys(without, 7, plain)).toEqual(['b#7']);
      // Two covered campaigns share the name `o/a`: the receipt qualifies both, and a dir accepts only its own qualified key.
      const dup = build([unit(`o/a@${withConfig}#7`, 'implement', ['implement']), unit('o/a@/other/.blackhole#7', 'review', ['review'])]);
      expect(unitKeys(withConfig, 7, dup)).toEqual([`o/a@${withConfig}#7`]);
      expect(receiptHolds(dup, unitKeys(withConfig, 7, dup), 'implementer')).toBe(true);
      expect(receiptHolds(dup, unitKeys(withConfig, 8, dup))).toBe(false);
      // A bare `o/a#7` unit is never matched by a dir once the repo name is qualified in the receipt.
      const mixed = build([unit('o/a#7', 'implement', ['implement']), unit('o/a@/other/.blackhole#1', 'review', ['review'])]);
      expect(receiptHolds(mixed, unitKeys(withConfig, 7, mixed))).toBe(false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
