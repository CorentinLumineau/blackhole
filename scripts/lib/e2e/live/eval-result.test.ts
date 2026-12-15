import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { parseEvalResult } from './eval-result.ts';

const fixture = (): Record<string, any> => JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'eval-result.fixture.json'), 'utf8'));
const run = (score: number, extra: Record<string, unknown> = {}) => ({ score, passed: score > 0, turns: 1, costUsd: 1, judgeCostUsd: 0.5, error: null, graders: [], ...extra });

describe('parseEvalResult (schemaVersion 1)', () => {
  test('reads the recorded result: case score and pass rate from aggregates, cost with judge cost', () => {
    const parsed = parseEvalResult(fixture(), 'with-without');
    expect(parsed.schemaKnown).toBe(true);
    expect(parsed.partial).toBe(false);
    expect(parsed.cases).toEqual([{ name: 'solid-02-trigger', score: 0, pass_rate: 0, baseline_delta: null }]);
    expect(parsed.costUsd).toBeCloseTo(0.3600321 + 0.0003264, 7);
    expect(parsed.noResult).toBe(false);
  });

  test('reads a recorded with-without result: a real without arm gives the delta the tool reports, judge cost of both arms', () => {
    const json = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'eval-result-with-without.fixture.json'), 'utf8'));
    const parsed = parseEvalResult(json, 'with-without');
    expect(json.cases[0].arms.without).toHaveLength(3);
    expect(parsed.cases).toEqual([{ name: 'solid-02-near-miss', score: 1, pass_rate: 1, baseline_delta: json.cases[0].aggregates.delta }]);
    expect(parsed.cases[0].baseline_delta).toBe(0);
    const judge = [...json.cases[0].arms.with, ...json.cases[0].arms.without].reduce((s: number, r: { judgeCostUsd: number }) => s + r.judgeCostUsd, 0);
    expect(judge).toBeGreaterThan(0);
    expect(parsed.costUsd).toBeCloseTo(json.costUsd + judge, 9);
    expect(parsed.noResult).toBe(false);
  });

  test('baseline_delta is the with-arm mean score minus the without-arm mean score', () => {
    const json = fixture();
    json.cases[0].arms.with = [run(1), run(0.5)];
    json.cases[0].arms.without = [run(0.25), run(0.25), run(0.25)];
    expect(parseEvalResult(json, 'with-without').cases[0].baseline_delta).toBeCloseTo(0.5, 10);
  });

  test('ablation none, or an absent or empty without arm, gives a null delta', () => {
    const json = fixture();
    json.cases[0].arms.without = [run(0)];
    expect(parseEvalResult(json, 'none').cases[0].baseline_delta).toBeNull();
    json.cases[0].arms.without = [];
    expect(parseEvalResult(json, 'with-without').cases[0].baseline_delta).toBeNull();
  });

  test('partial adds nothing to the cases but is reported', () => {
    const json = fixture();
    json.partial = true;
    expect(parseEvalResult(json, 'none').partial).toBe(true);
  });

  test('a null case score or an empty with arm is no result', () => {
    const nullScore = fixture();
    nullScore.cases[0].aggregates.score = null;
    expect(parseEvalResult(nullScore, 'none').noResult).toBe(true);
    const empty = fixture();
    empty.cases[0].arms.with = [];
    expect(parseEvalResult(empty, 'none').noResult).toBe(true);
    expect(parseEvalResult({ ...fixture(), cases: [] }, 'none').noResult).toBe(true);
  });

  test('an unknown or missing schemaVersion is not known, and the legacy field names are ignored', () => {
    expect(parseEvalResult({ ...fixture(), schemaVersion: 2 }, 'none')).toMatchObject({ schemaKnown: false, cases: [] });
    expect(parseEvalResult({ cases: [{ name: 'x', score: 1 }], total_cost_usd: 3 }, 'none')).toMatchObject({ schemaKnown: false, cases: [], costUsd: 0 });
    expect(parseEvalResult('nope', 'none').schemaKnown).toBe(false);
  });
});
