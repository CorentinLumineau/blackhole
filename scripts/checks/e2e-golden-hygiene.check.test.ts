import { describe, expect, test } from 'bun:test';
import { checkGoldenHygiene, goldenLeaks, runChecks } from './e2e-golden-hygiene.check.ts';

// Host-dependent fixtures are assembled so this file carries no literal host path.
const SHA = 'a'.repeat(40);
const tmpPath = ['', 'tmp', 'blackhole-x', 'queue.json'].join('/');
const homePath = ['', 'home', 'dev', 'repo'].join('/');

describe('goldenLeaks', () => {
  test('a normalised golden is clean', () => {
    expect(goldenLeaks('g/trace.json', '{\n  "at": "<ts>",\n  "sha": "<sha:1>",\n  "repo": "<repo>"\n}\n')).toEqual([]);
  });

  test('an ISO timestamp is reported with file and line', () => {
    expect(goldenLeaks('g/queue.json', '{\n  "at": "2026-12-01T10:20:30.000Z"\n}\n')).toEqual(['g/queue.json:2: contains an ISO timestamp']);
  });

  test('a 40-hex sha is reported with file and line', () => {
    expect(goldenLeaks('g/trace.json', `ok\nok\n{"sha":"${SHA}"}\n`)).toEqual(['g/trace.json:3: contains a 40-hex sha']);
  });

  test('a tmp path and a home path are each reported', () => {
    expect(goldenLeaks('g/forge-writes.jsonl', `${JSON.stringify({ p: tmpPath })}\n${JSON.stringify({ p: homePath })}\n`)).toEqual([
      'g/forge-writes.jsonl:1: contains a host path',
      'g/forge-writes.jsonl:2: contains a host path',
    ]);
  });

  test('a 39-hex string is not a sha', () => {
    expect(goldenLeaks('g/trace.json', `"${'a'.repeat(39)}"`)).toEqual([]);
  });
});

describe('runChecks on the committed goldens', () => {
  test('passes', () => {
    expect(runChecks()).toEqual([{ id: 'e2e-golden-hygiene', ok: true }]);
  });
});

describe('checkGoldenHygiene', () => {
  test('a leaking golden fails with file and line in the detail', () => {
    const result = checkGoldenHygiene(['g/queue.json'], () => '{\n  "at": "2026-12-01T10:20:30Z"\n}\n');
    expect(result.ok).toBe(false);
    expect(result.detail).toContain('g/queue.json:2: contains an ISO timestamp');
  });

  test('clean goldens pass', () => {
    expect(checkGoldenHygiene(['g/queue.json'], () => '{}\n')).toEqual({ id: 'e2e-golden-hygiene', ok: true });
  });
});
