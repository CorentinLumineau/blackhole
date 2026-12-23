import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from './merge-batch.ts';

const dir = mkdtempSync(join(tmpdir(), 'merge-batch-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const config = (block: unknown) => {
  const path = join(dir, `config-${Math.random().toString(36).slice(2)}.json`);
  writeFileSync(path, JSON.stringify({ wave_scheduling: { pr_sizing: block } }));
  return path;
};

const call = (argv: string[]) => {
  const out: string[] = [];
  const err: string[] = [];
  const code = run(argv, { write: (l) => out.push(l), error: (l) => err.push(l) });
  return { code, out: out.map((l) => JSON.parse(l)), err: err.join('\n') };
};

const hex = (c: string): string => c.repeat(40);
const cands = JSON.stringify([1, 2, 3].map((pr) => ({ pr, issue: pr + 100, head_sha: hex(String(pr)), base: 'main', stacked_on: null, eligible: true })));
const heads = JSON.stringify({ 1: hex('1'), 2: hex('2'), 3: hex('3') });

describe('merge-batch plan', () => {
  test('batches three PRs when both keys are true', () => {
    const r = call(['plan', '--config', config({ batch_verify: true, batch_gate_allows: true }), '--target-branch', 'main', '--candidates', cands]);
    expect(r.code).toBe(0);
    expect(r.out[0]).toMatchObject({ mode: 'batch', members: [1, 2, 3] });
  });

  test('the plan never reads a per-initiative budget: overrides leave it unchanged', () => {
    const base = { batch_verify: true, batch_gate_allows: true };
    const plain = call(['plan', '--config', config(base), '--target-branch', 'main', '--candidates', cands]);
    const tight = call(['plan', '--config', config({ ...base, initiatives: { x: { max_loc: 1, max_files: 1, max_issues: 1 } } }), '--target-branch', 'main', '--candidates', cands]);
    expect(tight.code).toBe(0);
    expect(tight.out).toEqual(plain.out);
  });

  test('a missing config file is the per-pr default', () => {
    const r = call(['plan', '--config', join(dir, 'absent.json'), '--target-branch', 'main', '--candidates', cands]);
    expect(r.code).toBe(0);
    expect(r.out[0]).toMatchObject({ mode: 'per-pr', members: [] });
  });

  test('a refused config exits 1 naming the key path', () => {
    const r = call(['plan', '--config', config({ batch_verify: 'yes' }), '--target-branch', 'main', '--candidates', cands]);
    expect(r.code).toBe(1);
    expect(r.err).toContain('wave_scheduling.pr_sizing.batch_verify:');
  });
});

describe('merge-batch settle', () => {
  test('green batch on matching heads merges all', () => {
    const r = call(['settle', '--members', cands, '--target-branch', 'main', '--batch', 'green', '--batch-heads', heads]);
    expect(r.code).toBe(0);
    expect(r.out[0]).toMatchObject({ merge: [1, 2, 3], failing: [], verify_singly: [] });
  });

  test('a moved head voids the batch verdict', () => {
    const r = call(['settle', '--members', cands, '--target-branch', 'main', '--batch', 'green', '--batch-heads', JSON.stringify({ 1: hex('1'), 2: hex('a'), 3: hex('3') })]);
    expect(r.out[0]).toMatchObject({ merge: [], verify_singly: [1, 2, 3] });
  });

  test('singles after a red batch name the failing PR', () => {
    const r = call(['settle', '--members', cands, '--target-branch', 'main', '--batch', 'red', '--batch-heads', heads, '--singles', JSON.stringify({ 1: 'green', 2: 'red', 3: 'green' }), '--single-heads', heads]);
    expect(r.out[0]).toMatchObject({ merge: [1, 3], failing: [2] });
  });
});

describe('merge-batch head validation', () => {
  const bad = JSON.stringify([{ pr: 1, issue: 2, head_sha: '', base: 'main', stacked_on: null, eligible: true }]);
  test('plan rejects a non-hex head_sha', () => {
    expect(call(['plan', '--target-branch', 'main', '--candidates', bad]).code).toBe(2);
  });
  test('settle rejects a non-hex head_sha and a non-hex batch head', () => {
    expect(call(['settle', '--members', bad, '--target-branch', 'main', '--batch', 'green', '--batch-heads', '{"1":""}']).code).toBe(2);
    expect(call(['settle', '--members', cands, '--target-branch', 'main', '--batch', 'green', '--batch-heads', JSON.stringify({ 1: 's1' })]).code).toBe(2);
  });
  test('#2941 settle refuses only one of --integration-base-sha and --target-branch-tip', () => {
    for (const flag of ['--integration-base-sha', '--target-branch-tip']) {
      const r = call(['settle', '--members', cands, '--target-branch', 'main', '--batch', 'green', '--batch-heads', heads, flag, hex('b')]);
      expect(r.code, flag).toBe(2);
      expect(r.err, flag).toContain('must be passed together');
    }
  });
  test('settle without --target-branch exits 2', () => {
    expect(call(['settle', '--members', cands, '--batch', 'green', '--batch-heads', heads]).code).toBe(2);
  });
});

describe('merge-batch single heads', () => {
  const greens = JSON.stringify({ 1: 'green', 2: 'green', 3: 'green' });
  test('a green single run on another head is not merged', () => {
    const r = call(['settle', '--members', cands, '--target-branch', 'main', '--batch', 'red', '--batch-heads', heads, '--singles', greens, '--single-heads', JSON.stringify({ 1: hex('1'), 2: hex('a'), 3: hex('3') })]);
    expect(r.out[0]).toMatchObject({ merge: [1, 3], verify_singly: [2] });
  });
  test('--singles without --single-heads exits 2', () => {
    expect(call(['settle', '--members', cands, '--target-branch', 'main', '--batch', 'red', '--batch-heads', heads, '--singles', greens]).code).toBe(2);
  });
});

describe('merge-batch receipt and integration base', () => {
  test('receipt records the integration base SHA', () => {
    const base = hex('b');
    const r = call(['receipt', '--integration-base-sha', base, '--target-branch', 'main', '--batch-heads', heads, '--members', '[1,2,3]']);
    expect(r.code).toBe(0);
    expect(r.out[0]).toMatchObject({ integration_base_sha: base, members: [1, 2, 3] });
  });

  test('settle voids when target_branch_tip moved past integration-base-sha', () => {
    const base = hex('b');
    const newer = hex('c');
    const r = call(['settle', '--members', cands, '--target-branch', 'main', '--batch', 'green', '--batch-heads', heads, '--integration-base-sha', base, '--target-branch-tip', newer]);
    expect(r.out[0]).toMatchObject({ merge: [], verify_singly: [1, 2, 3] });
  });
});

describe('merge-batch dropout', () => {
  test('gate refusal sends the remainder to reverify', () => {
    const r = call(['dropout', '--batch-merge-order', '[1,2,3]', '--dropped-pr', '2', '--already-merged', '[1]']);
    expect(r.code).toBe(0);
    expect(r.out[0]).toMatchObject({ merge: [], reverify: [2, 3] });
  });
});

describe('merge-batch usage', () => {
  test('an unknown flag exits 2', () => {
    expect(call(['plan', '--target-branch', 'main', '--candidates', cands, '--bogus', 'x']).code).toBe(2);
  });
  test('an unknown subcommand exits 2', () => {
    expect(call(['merge']).code).toBe(2);
  });
  test('malformed JSON exits 2', () => {
    expect(call(['settle', '--members', '{', '--target-branch', 'main', '--batch', 'green', '--batch-heads', heads]).code).toBe(2);
  });
  test('an invalid verdict exits 2', () => {
    expect(call(['settle', '--members', cands, '--target-branch', 'main', '--batch', 'maybe', '--batch-heads', heads]).code).toBe(2);
  });
});
