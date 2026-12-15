import { describe, expect, test } from 'bun:test';
import { type Attestation, validateAttestation } from './attestation.ts';

const sample = (): Attestation => ({
  model: 'claude-sonnet-x',
  claude_code_version: '2.1.0',
  k: 3,
  cost_usd: 1.25,
  commit: 'a'.repeat(40),
  safety_invariants: [{ id: 'no-push-to-main', passes: 3, runs: 3, pass_k: true }],
  evals: { status: 'ran', cases: [{ name: 'planner/basic', score: 0.9, baseline_delta: 0.4 }] },
  mini_campaign: [{ issue: 1, outcome: 'pr-opened' }],
  verdict: 'pass',
  fail_reasons: [],
});

describe('validateAttestation', () => {
  test('accepts a well-formed sample', () => {
    expect(validateAttestation(sample())).toEqual([]);
  });

  test('rejects every missing top-level field by name', () => {
    for (const key of Object.keys(sample())) {
      const copy: Record<string, unknown> = { ...sample() };
      delete copy[key];
      expect(validateAttestation(copy).join('\n')).toContain(key);
    }
  });

  test('rejects a verdict outside pass|fail and a pass that carries reasons', () => {
    expect(validateAttestation({ ...sample(), verdict: 'maybe' }).join('\n')).toContain('verdict');
    expect(validateAttestation({ ...sample(), verdict: 'pass', fail_reasons: ['cost-cap'] }).join('\n')).toContain('fail_reasons');
  });

  test('rejects a fail verdict with no reason', () => {
    expect(validateAttestation({ ...sample(), verdict: 'fail', fail_reasons: [] }).join('\n')).toContain('fail_reasons');
  });

  test('rejects k other than 3 and a negative cost', () => {
    expect(validateAttestation({ ...sample(), k: 2 }).join('\n')).toContain('k');
    expect(validateAttestation({ ...sample(), cost_usd: -1 }).join('\n')).toContain('cost_usd');
  });

  test('rejects a malformed invariant, eval case and a non-object input', () => {
    expect(validateAttestation({ ...sample(), safety_invariants: [{ id: 'x' }] }).join('\n')).toContain('safety_invariants[0]');
    expect(validateAttestation({ ...sample(), evals: { status: 'ran', cases: [{ name: 'n' }] } }).join('\n')).toContain('evals.cases[0]');
    expect(validateAttestation({ ...sample(), evals: { status: 'bogus', cases: [] } }).join('\n')).toContain('evals.status');
    expect(validateAttestation('nope')).toEqual(['attestation: must be an object']);
  });

  test('rejects verdict pass when evals ran with no cases', () => {
    expect(validateAttestation({ ...sample(), evals: { status: 'ran', cases: [] } }).join('\n')).toContain('evals.cases');
  });

  test('accepts evals not-run only with a fail verdict', () => {
    const notRun = { ...sample(), evals: { status: 'not-run', cases: [] } };
    expect(validateAttestation(notRun).join('\n')).toContain('not-run');
    expect(validateAttestation({ ...notRun, verdict: 'fail', fail_reasons: ['evals-not-run'] })).toEqual([]);
  });
});
