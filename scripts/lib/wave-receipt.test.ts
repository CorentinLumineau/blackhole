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
      expect(unitKeys(withConfig, 7)).toEqual(['o/a#7', `o/a@${withConfig}#7`]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
