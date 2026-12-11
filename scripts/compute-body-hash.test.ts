import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import * as path from 'path';
import { computeBodyHash } from './lib/body-hash.ts';

const script = path.join(import.meta.dir, 'compute-body-hash.ts');

const run = (input: string) =>
  spawnSync('bun', ['run', script], { input, encoding: 'utf-8' });

describe('compute-body-hash CLI', () => {
  test('prints deterministic body hash for valid JSON payload', () => {
    const payload = { title: 'Fix $PATH `quoting` "issue"', body: 'Line 1\nLine 2' };
    const r = run(JSON.stringify(payload));
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toBe(computeBodyHash(payload.title, payload.body));
  });

  test('exits 2 on empty stdin', () => {
    const r = run('   \n');
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('empty stdin payload');
  });

  test('exits 2 on invalid JSON', () => {
    const r = run('{not-json');
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('stdin JSON parse failed');
  });

  test('exits 2 when title or body is missing or non-string', () => {
    const missingBody = run(JSON.stringify({ title: 'Only title' }));
    expect(missingBody.status).toBe(2);
    expect(missingBody.stderr).toContain('{"title": string, "body": string}');

    const wrongType = run(JSON.stringify({ title: 123, body: 'ok' }));
    expect(wrongType.status).toBe(2);
    expect(wrongType.stderr).toContain('{"title": string, "body": string}');
  });
});
