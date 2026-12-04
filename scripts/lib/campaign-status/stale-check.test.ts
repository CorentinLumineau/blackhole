import { afterEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { checkStale, recordRefresh, STATE_FILES } from './stale-check.ts';

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) fs.rmSync(dirs.pop() as string, { recursive: true, force: true });
});

const T = 1_800_000_000; // epoch seconds
const touch = (file: string, sec: number): void => fs.utimesSync(file, sec, sec);

function fixture(): { dir: string; batch: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stale-check-'));
  dirs.push(dir);
  for (const name of STATE_FILES) fs.writeFileSync(path.join(dir, name), '{}');
  const batch = path.join(dir, 'writes.json');
  fs.writeFileSync(batch, '[]');
  return { dir, batch };
}

describe('checkStale', () => {
  test('never refreshed is stale and says so', () => {
    const { dir } = fixture();
    const result = checkStale(dir);
    expect(result.stale).toBe(true);
    expect(result.reason).toContain('never refreshed');
  });

  test.each(STATE_FILES)('%s newer than the record flips it stale', (name) => {
    const { dir, batch } = fixture();
    for (const n of STATE_FILES) touch(path.join(dir, n), T - 10);
    touch(batch, T);
    recordRefresh(dir, batch);
    touch(path.join(dir, name), T + 1);
    const result = checkStale(dir);
    expect(result.stale).toBe(true);
    expect(result.newer).toEqual([name]);
  });

  test('state files at or before the record are current; a missing one is ignored', () => {
    const { dir, batch } = fixture();
    fs.rmSync(path.join(dir, 'owner-decisions.json'));
    touch(path.join(dir, 'queue.json'), T);
    touch(path.join(dir, 'findings-ledger.json'), T - 5);
    touch(batch, T);
    recordRefresh(dir, batch);
    expect(checkStale(dir)).toMatchObject({ stale: false, newer: [] });
  });

  test('an unparseable record counts as never refreshed', () => {
    const { dir } = fixture();
    fs.writeFileSync(path.join(dir, 'status-refresh.json'), '{nope');
    expect(checkStale(dir).stale).toBe(true);
  });

  test('writes nothing', () => {
    const { dir } = fixture();
    const before = fs.readdirSync(dir).sort();
    checkStale(dir);
    expect(fs.readdirSync(dir).sort()).toEqual(before);
  });
});

describe('recordRefresh', () => {
  test("stores the file's mtime as ISO and leaves no .tmp", () => {
    const { dir, batch } = fixture();
    touch(batch, T);
    expect(recordRefresh(dir, batch)).toBe(new Date(T * 1000).toISOString());
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'status-refresh.json'), 'utf-8'))).toEqual({ refreshed_at: new Date(T * 1000).toISOString() });
    expect(fs.existsSync(path.join(dir, 'status-refresh.json.tmp'))).toBe(false);
  });

  test('a missing file throws and leaves the previous record byte-identical', () => {
    const { dir, batch } = fixture();
    recordRefresh(dir, batch);
    const before = fs.readFileSync(path.join(dir, 'status-refresh.json'), 'utf-8');
    expect(() => recordRefresh(dir, path.join(dir, 'absent.json'))).toThrow();
    expect(fs.readFileSync(path.join(dir, 'status-refresh.json'), 'utf-8')).toBe(before);
  });
});
