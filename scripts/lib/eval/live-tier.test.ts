import { describe, expect, it } from 'bun:test';
import {
  PASS_RATE_FLOOR,
  ablationEffect,
  exactInterval,
  formatEffortReport,
  formatLiveReport,
  summariseTrials,
  verdict,
} from './live-tier.ts';

describe('live-tier statistical helpers', () => {
  it('computes exact Clopper-Pearson 95% confidence intervals', () => {
    const allPass = exactInterval(10, 10);
    expect(allPass.upper).toBe(1);
    expect(allPass.lower).toBeGreaterThan(0.69);
    expect(allPass.lower).toBeLessThan(0.75);

    const nonePass = exactInterval(0, 10);
    expect(nonePass.lower).toBe(0);
    expect(nonePass.upper).toBeLessThan(0.32);

    expect(() => exactInterval(1, 0)).toThrow();
    expect(() => exactInterval(5, 3)).toThrow();
  });

  it('classifies verdicts as PASS, FAIL, or INCONCLUSIVE against PASS_RATE_FLOOR', () => {
    expect(PASS_RATE_FLOOR).toBe(0.8);
    expect(verdict(5, 5)).toBe('PASS');
    expect(verdict(2, 10)).toBe('FAIL');
    expect(verdict(4, 5)).toBe('INCONCLUSIVE');
  });

  it('reports what each effort costs per run and per held run, and n/a where no cost or no pass is known', () => {
    const run = { fixture: 'f1', effort: 'low', pass: true, costUsd: 0.1, outputTokens: 100 };
    const report = formatEffortReport([
      run,
      { ...run, pass: false, costUsd: 0.3, outputTokens: 301 },
      { ...run, effort: 'high', pass: false },
      { ...run, fixture: 'f2', costUsd: null, outputTokens: null },
    ]);
    expect(report).toContain('| `f1` | low | 1/2 | 0.200 | 0.400 | 201 |');
    expect(report).toContain('| `f1` | high | 0/1 | 0.100 | n/a | 100 |');
    expect(report).toContain('| `f2` | low | 1/1 | n/a | n/a | n/a |');
  });

  it('computes ablationEffect and formats live markdown report', () => {
    expect(ablationEffect({ passes: 5, k: 5 }, { passes: 1, k: 10 })).toBe('rule-bound');
    expect(ablationEffect({ passes: 5, k: 5 }, { passes: 5, k: 5 })).toBe('not-rule-bound');
    expect(ablationEffect({ passes: 4, k: 5 }, { passes: 0, k: 10 })).toBe('inconclusive');

    const summary = summariseTrials([
      { fixture: 'f1', assertion: 'a1', pass: true },
      { fixture: 'f1', assertion: 'a1', pass: true },
      { fixture: 'f1', assertion: 'a1', pass: true },
      { fixture: 'f2', assertion: 'a2', pass: false },
      { fixture: 'f2', assertion: 'a2', pass: false },
      { fixture: 'f2', assertion: 'a2', pass: false },
      { fixture: 'f2', assertion: 'a2', pass: false },
      { fixture: 'f2', assertion: 'a2', pass: false },
    ]);
    expect(summary.length).toBe(2);
    expect(summary[0].verdict).toBe('PASS');
    expect(summary[1].verdict).toBe('FAIL');

    const md = formatLiveReport(summary);
    expect(md).toContain('## Live Tier Evaluation Summary');
    expect(md).toContain('`f1/a1`');
    expect(md).toContain('**PASS**');
    expect(md).toContain('**FAIL**');
  });
});
