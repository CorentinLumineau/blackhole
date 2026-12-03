import { afterEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from '../fs.ts';
import { checkStale, recordRefresh, REFRESH_RECORD_FILE } from './stale-check.ts';

const dirs: string[] = [];
const campaign = (): string => {
  const d = makeTempDir('stale-check');
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const T = 1_700_000_000; // seconds
const touch = (dir: string, name: string, sec: number, body = '{}') => {
  const file = path.join(dir, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
  fs.utimesSync(file, sec, sec);
};
const record = (dir: string, sec: number) =>
  touch(dir, REFRESH_RECORD_FILE, sec, JSON.stringify({ refreshed_at: new Date(sec * 1000).toISOString() }));

describe('checkStale', () => {
  test('no record file with state present is stale (never refreshed)', () => {
    const dir = campaign();
    touch(dir, 'queue.json', T);
    const result = checkStale(dir);
    expect(result.stale).toBe(true);
    expect(result.refreshedAt).toBeNull();
  });

  for (const name of ['queue.json', 'findings-ledger.json', 'owner-decisions.json']) {
    test(`${name} newer than the record is stale and named`, () => {
      const dir = campaign();
      record(dir, T);
      touch(dir, name, T + 1);
      const result = checkStale(dir);
      expect(result.stale).toBe(true);
      expect(result.newer).toEqual([name]);
    });
  }

  test('all state files at or before the record is fresh', () => {
    const dir = campaign();
    touch(dir, 'queue.json', T - 5);
    touch(dir, 'findings-ledger.json', T);
    record(dir, T);
    expect(checkStale(dir)).toEqual({ stale: false, refreshedAt: new Date(T * 1000).toISOString(), newer: [] });
  });

  test('a missing owner-decisions.json is ignored', () => {
    const dir = campaign();
    touch(dir, 'queue.json', T - 1);
    record(dir, T);
    expect(checkStale(dir).stale).toBe(false);
  });

  for (const body of ['', '{not json', '{"refreshed_at": "nope"}', '[]']) {
    test(`unusable record ${JSON.stringify(body)} means never refreshed`, () => {
      const dir = campaign();
      touch(dir, 'queue.json', T);
      touch(dir, REFRESH_RECORD_FILE, T + 10, body);
      const result = checkStale(dir);
      expect(result.stale).toBe(true);
      expect(result.refreshedAt).toBeNull();
    });
  }

  test('reads only: directory listing and mtimes are unchanged', () => {
    const dir = campaign();
    touch(dir, 'queue.json', T);
    record(dir, T + 1);
    const snapshot = () =>
      fs.readdirSync(dir, { recursive: true }).map(String).sort().map((f) => `${f}:${fs.statSync(path.join(dir, f)).mtimeMs}`);
    const before = snapshot();
    checkStale(dir);
    expect(snapshot()).toEqual(before);
  });
});

describe('recordRefresh', () => {
  test('ok writes {refreshed_at} and leaves no tmp file', () => {
    const dir = campaign();
    recordRefresh(dir, 'ok', '2026-01-01T00:00:00.000Z');
    const file = path.join(dir, REFRESH_RECORD_FILE);
    expect(JSON.parse(fs.readFileSync(file, 'utf-8'))).toEqual({ refreshed_at: '2026-01-01T00:00:00.000Z' });
    expect(fs.existsSync(`${file}.tmp`)).toBe(false);
  });

  test('failed leaves an existing record byte-identical', () => {
    const dir = campaign();
    record(dir, T);
    const file = path.join(dir, REFRESH_RECORD_FILE);
    const before = fs.readFileSync(file);
    recordRefresh(dir, 'failed', '2030-01-01T00:00:00.000Z');
    expect(fs.readFileSync(file).equals(before)).toBe(true);
  });

  test('failed with no record creates none', () => {
    const dir = campaign();
    recordRefresh(dir, 'failed', '2030-01-01T00:00:00.000Z');
    expect(fs.existsSync(path.join(dir, REFRESH_RECORD_FILE))).toBe(false);
  });

  test('a recorded refresh makes newer-than-before state fresh', () => {
    const dir = campaign();
    touch(dir, 'queue.json', T);
    const now = new Date((T + 60) * 1000).toISOString();
    recordRefresh(dir, 'ok', now);
    expect(checkStale(dir).stale).toBe(false);
  });
});
