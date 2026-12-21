import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from './fs.ts';
import { appendUsageReading, liveAccountWindows, readingsFor, readUsageHistory } from './usage-history.ts';

const R = (observed_at: number, used_percentage = 10) => ({ observed_at, used_percentage, resets_at: 2_000_000_000 });

describe('usage-history.jsonl', () => {
  let dir: string;
  let file: string;
  beforeEach(() => {
    dir = makeTempDir('usage-history');
    file = path.join(dir, 'nested', 'usage-history.jsonl');
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  test('a missing file reads as no history; an append creates it', () => {
    expect(readUsageHistory(file)).toEqual([]);
    appendUsageReading(file, R(100, 21));
    expect(readUsageHistory(file)).toEqual([R(100, 21)]);
  });

  test('one reading per observed_at: a repeat probe of the same event replaces it', () => {
    appendUsageReading(file, R(100, 21));
    appendUsageReading(file, R(200, 30));
    appendUsageReading(file, R(100, 22));
    expect(readUsageHistory(file)).toEqual([R(100, 22), R(200, 30)]);
  });

  test('rows of two accounts at the same observed_at are both kept; the same account replaces its own', () => {
    appendUsageReading(file, { ...R(100, 21), account: 'acct-a' });
    appendUsageReading(file, { ...R(100, 40), account: 'acct-b' });
    appendUsageReading(file, { ...R(100, 22), account: 'acct-a' });
    appendUsageReading(file, R(100, 50));
    const rows = readUsageHistory(file);
    expect(rows.map((r) => [r.account, r.used_percentage]).sort()).toEqual([[undefined, 50], ['acct-a', 22], ['acct-b', 40]]);
  });

  test('a row with a non-string account is dropped on read', () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify({ ...R(100), account: 7 })}\n${JSON.stringify({ ...R(200), account: 'acct-a' })}\n`);
    expect(readUsageHistory(file)).toEqual([{ ...R(200), account: 'acct-a' }]);
  });

  test('keeps the newest 200 readings, oldest dropped first', () => {
    for (let i = 1; i <= 205; i++) appendUsageReading(file, R(i));
    const kept = readUsageHistory(file);
    expect(kept).toHaveLength(200);
    expect(kept[0].observed_at).toBe(6);
    expect(kept.at(-1)!.observed_at).toBe(205);
  });

  test('torn or foreign lines are skipped on read', () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(R(100))}\n{"observed_at":"x"}\nnot json\n${JSON.stringify(R(200))}\n`);
    expect(readUsageHistory(file)).toEqual([R(100), R(200)]);
  });
});

describe('liveAccountWindows', () => {
  const NOW = 1_900_000_000;
  const LEASE = 40 * 60;
  const W = (observed_at: number, resets_at: number) => ({ observed_at, used_percentage: 10, resets_at });

  test('one account reading several times in the lease is one window', () => {
    expect(liveAccountWindows([W(NOW - 600, NOW + 86_400), W(NOW - 60, NOW + 86_400 + 30)], NOW, LEASE)).toEqual([NOW + 86_400]);
  });

  test('two unexpired weekly resets read within the lease are two windows', () => {
    expect(liveAccountWindows([W(NOW - 600, NOW + 86_400), W(NOW - 60, NOW + 300_000)], NOW, LEASE)).toEqual([NOW + 86_400, NOW + 300_000]);
  });

  test('a reading older than the lease and a reading whose window has reset are ignored', () => {
    const readings = [W(NOW - LEASE - 1, NOW + 300_000), W(NOW - 120, NOW - 1), W(NOW - 60, NOW + 86_400)];
    expect(liveAccountWindows(readings, NOW, LEASE)).toEqual([NOW + 86_400]);
  });

  test('no history is no window', () => {
    expect(liveAccountWindows([], NOW, LEASE)).toEqual([]);
  });
});

describe('readingsFor', () => {
  const A = (observed_at: number) => ({ ...R(observed_at), account: 'acct-a' });
  const B = (observed_at: number) => ({ ...R(observed_at), account: 'acct-b' });

  test('the session keeps its own rows and never another key rows', () => {
    expect(readingsFor([A(1), B(2), A(3), B(4)], 'acct-a')).toEqual([A(1), A(3)]);
  });

  test('with no own row, the unkeyed rows apply', () => {
    expect(readingsFor([R(1), B(2), R(3)], 'acct-a')).toEqual([R(1), R(3)]);
  });

  test('any own row suppresses the unkeyed rows, newer or not', () => {
    expect(readingsFor([A(1), R(5)], 'acct-a')).toEqual([A(1)]);
  });

  test('another key only and no unkeyed row is no reading', () => {
    expect(readingsFor([B(1), B(2)], 'acct-a')).toEqual([]);
  });
});
