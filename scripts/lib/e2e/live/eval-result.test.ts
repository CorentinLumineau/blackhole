import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { parseEvalCase, parseEvalResult } from './eval-result.ts';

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

  test('a null case score, missing/non-finite passRate, or an empty with arm is no result', () => {
    const nullScore = fixture();
    nullScore.cases[0].aggregates.score = null;
    expect(parseEvalResult(nullScore, 'none').noResult).toBe(true);
    const nullPassRate = fixture();
    nullPassRate.cases[0].aggregates.passRate = null;
    expect(parseEvalResult(nullPassRate, 'none').noResult).toBe(true);
    const missingPassRate = fixture();
    delete missingPassRate.cases[0].aggregates.passRate;
    expect(parseEvalResult(missingPassRate, 'none').noResult).toBe(true);
    const nanPassRate = fixture();
    nanPassRate.cases[0].aggregates.passRate = Number.NaN;
    expect(parseEvalResult(nanPassRate, 'none').noResult).toBe(true);
    const empty = fixture();
    empty.cases[0].arms.with = [];
    expect(parseEvalResult(empty, 'none').noResult).toBe(true);
    expect(parseEvalResult({ ...fixture(), cases: [] }, 'none').noResult).toBe(true);
  });

  test('returns null baseline_delta when any with or without arm run is unscored or non-finite', () => {
    const erroredWithout = parseEvalResult(
      {
        schemaVersion: 1,
        costUsd: 0.5,
        cases: [
          {
            name: 'c',
            aggregates: { score: 0.8, passRate: 1 },
            arms: { with: [{ score: 0.8 }], without: [{ score: null, error: 'timeout' }] },
          },
        ],
      },
      'with-without',
    );
    expect(erroredWithout.cases[0].baseline_delta).toBeNull();
    expect(erroredWithout.noResult).toBe(false);

    for (const badScore of [null, undefined, Number.NaN, Number.POSITIVE_INFINITY, '0.5']) {
      const badWithout = parseEvalResult(
        {
          schemaVersion: 1,
          costUsd: 0.5,
          cases: [
            {
              name: 'mixed-without',
              aggregates: { score: 0.8, passRate: 1 },
              arms: { with: [run(0.8)], without: [run(0.2), { score: badScore, error: 'rate limit' }] },
            },
          ],
        },
        'with-without',
      );
      expect(badWithout.cases[0].baseline_delta).toBeNull();

      const badWith = parseEvalResult(
        {
          schemaVersion: 1,
          costUsd: 0.5,
          cases: [
            {
              name: 'mixed-with',
              aggregates: { score: 0.8, passRate: 1 },
              arms: { with: [run(0.8), { score: badScore, error: 'rate limit' }], without: [run(0.2)] },
            },
          ],
        },
        'with-without',
      );
      expect(badWith.cases[0].baseline_delta).toBeNull();
    }
  });

  test('an unknown or missing schemaVersion is not known, and the legacy field names are ignored', () => {
    expect(parseEvalResult({ ...fixture(), schemaVersion: 2 }, 'none')).toMatchObject({ schemaKnown: false, cases: [] });
    expect(parseEvalResult({ cases: [{ name: 'x', score: 1 }], total_cost_usd: 3 }, 'none')).toMatchObject({ schemaKnown: false, cases: [], costUsd: 0 });
    expect(parseEvalResult('nope', 'none').schemaKnown).toBe(false);
  });

  test('aggregates judgeCost and noResult across multiple cases', () => {
    const valid = parseEvalResult(
      {
        schemaVersion: 1,
        costUsd: 1.5,
        cases: [
          {
            name: 'case-a',
            aggregates: { score: 0.8, passRate: 0.8 },
            arms: { with: [run(0.8, { judgeCostUsd: 0.1 })], without: [run(0.4, { judgeCostUsd: 0.2 })] },
          },
          {
            name: 'case-b',
            aggregates: { score: 0.6, passRate: 0.5 },
            arms: { with: [run(0.6, { judgeCostUsd: 0.3 })], without: [] },
          },
        ],
      },
      'with-without',
    );
    expect(valid.noResult).toBe(false);
    expect(valid.costUsd).toBeCloseTo(2.1, 10);
    expect(valid.cases).toEqual([
      { name: 'case-a', score: 0.8, pass_rate: 0.8, baseline_delta: expect.closeTo(0.4, 10) },
      { name: 'case-b', score: 0.6, pass_rate: 0.5, baseline_delta: null },
    ]);

    const withMissing = parseEvalResult(
      {
        schemaVersion: 1,
        costUsd: 1,
        cases: [
          {
            name: 'ok',
            aggregates: { score: 1, passRate: 1 },
            arms: { with: [run(1, { judgeCostUsd: 0.25 })] },
          },
          {
            name: 'missing-score',
            aggregates: {},
            arms: { with: [run(0.5, { judgeCostUsd: 0.75 })] },
          },
        ],
      },
      'none',
    );
    expect(withMissing.noResult).toBe(true);
    expect(withMissing.costUsd).toBeCloseTo(2, 10);
    expect(withMissing.cases).toHaveLength(2);
  });

  test('defaults missing name, arms, and aggregates to unnamed and zeroes', () => {
    const parsed = parseEvalResult({ schemaVersion: 1, cases: [{}] }, 'with-without');
    expect(parsed).toEqual({
      cases: [{ name: 'unnamed', score: 0, pass_rate: 0, baseline_delta: null }],
      costUsd: 0,
      partial: false,
      schemaKnown: true,
      noResult: true,
    });
  });

  test('ignores non-finite numbers in costUsd and judgeCostUsd', () => {
    const parsed = parseEvalResult(
      {
        schemaVersion: 1,
        costUsd: Number.NaN,
        cases: [
          {
            name: 'non-finite-costs',
            aggregates: { score: 1, passRate: 1 },
            arms: {
              with: [
                run(1, { judgeCostUsd: Number.POSITIVE_INFINITY }),
                run(1, { judgeCostUsd: 0.25 }),
              ],
              without: [
                run(0.5, { judgeCostUsd: Number.NEGATIVE_INFINITY }),
                run(0.5, { judgeCostUsd: Number.NaN }),
              ],
            },
          },
        ],
      },
      'with-without',
    );
    expect(parsed.costUsd).toBeCloseTo(0.25, 10);
    expect(parsed.noResult).toBe(false);

    const infiniteTopCost = parseEvalResult(
      {
        schemaVersion: 1,
        costUsd: Number.POSITIVE_INFINITY,
        cases: [
          {
            name: 'top-inf',
            aggregates: { score: 1, passRate: 1 },
            arms: { with: [run(1, { judgeCostUsd: 0.5 })] },
          },
        ],
      },
      'none',
    );
    expect(infiniteTopCost.costUsd).toBeCloseTo(0.5, 10);
  });

  test('treats non-array cases as empty with noResult true', () => {
    for (const cases of [undefined, null, 'bad', 42, { a: 1 }]) {
      expect(parseEvalResult({ schemaVersion: 1, cases }, 'none')).toEqual({
        cases: [],
        costUsd: 0,
        partial: false,
        schemaKnown: true,
        noResult: true,
      });
    }
  });
});

describe('parseEvalCase', () => {
  test('parses a complete case with delta and combined judgeCost', () => {
    const parsed = parseEvalCase(
      {
        name: 'trigger-case',
        aggregates: { score: 0.75, passRate: 0.5 },
        arms: {
          with: [run(1, { judgeCostUsd: 0.1 }), run(0.5, { judgeCostUsd: 0.2 })],
          without: [run(0.25, { judgeCostUsd: 0.3 })],
        },
      },
      'with-without',
    );
    expect(parsed.evalCase.name).toBe('trigger-case');
    expect(parsed.evalCase.score).toBe(0.75);
    expect(parsed.evalCase.pass_rate).toBe(0.5);
    expect(parsed.evalCase.baseline_delta).toBeCloseTo(0.5, 10);
    expect(parsed.judgeCost).toBeCloseTo(0.6, 10);
    expect(parsed.missingResult).toBe(false);
  });

  test('defaults missing fields and marks missingResult when score or with runs are absent', () => {
    expect(parseEvalCase({}, 'with-without')).toEqual({
      evalCase: { name: 'unnamed', score: 0, pass_rate: 0, baseline_delta: null },
      judgeCost: 0,
      missingResult: true,
    });

    const emptyWith = parseEvalCase(
      { name: 'no-with', aggregates: { score: 0.9, passRate: 1 }, arms: { with: [], without: [run(0.2, { judgeCostUsd: 0.4 })] } },
      'with-without',
    );
    expect(emptyWith).toEqual({
      evalCase: { name: 'no-with', score: 0.9, pass_rate: 1, baseline_delta: null },
      judgeCost: 0.4,
      missingResult: true,
    });
  });

  test('ignores non-object runs and non-finite judgeCostUsd and score values', () => {
    const parsed = parseEvalCase(
      {
        name: 'messy',
        aggregates: { score: Number.NaN, passRate: Number.POSITIVE_INFINITY },
        arms: {
          with: [null, 'bad', run(1, { judgeCostUsd: Number.NaN }), run(0.5, { judgeCostUsd: 0.15 })],
          without: [undefined, run(0.25, { judgeCostUsd: Number.POSITIVE_INFINITY })],
        },
      },
      'with-without',
    );
    expect(parsed.evalCase.name).toBe('messy');
    expect(parsed.evalCase.score).toBe(0);
    expect(parsed.evalCase.pass_rate).toBe(0);
    expect(parsed.evalCase.baseline_delta).toBeCloseTo(0.5, 10);
    expect(parsed.judgeCost).toBeCloseTo(0.15, 10);
    expect(parsed.missingResult).toBe(true);
  });

  test('marks missingResult when aggregates.passRate is missing or non-finite', () => {
    for (const passRate of [undefined, null, Number.NaN, Number.POSITIVE_INFINITY]) {
      const parsed = parseEvalCase(
        {
          name: 'missing-pass-rate',
          aggregates: { score: 0.9, ...(passRate === undefined ? {} : { passRate }) },
          arms: { with: [run(0.9)] },
        },
        'none',
      );
      expect(parsed.evalCase.pass_rate).toBe(0);
      expect(parsed.missingResult).toBe(true);
    }
  });

  test('returns null baseline_delta for unscored arm runs while retaining their judgeCost', () => {
    const parsed = parseEvalCase(
      {
        name: 'unscored-arm',
        aggregates: { score: 0.8, passRate: 1 },
        arms: {
          with: [run(0.8, { judgeCostUsd: 0.1 })],
          without: [{ score: null, judgeCostUsd: 0.2, error: 'rate limit' }],
        },
      },
      'with-without',
    );
    expect(parsed.evalCase.baseline_delta).toBeNull();
    expect(parsed.judgeCost).toBeCloseTo(0.3, 10);
    expect(parsed.missingResult).toBe(false);
  });
});
