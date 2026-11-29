import { describe, expect, test } from 'bun:test';
import { PR_SIZING_DEFAULTS, PR_SIZING_ENGINE_ACTIVE, readPrSizing, resolveEffectiveMode } from './pr-sizing.ts';

const withBlock = (block: unknown) => ({ wave_scheduling: { pr_sizing: block } });
const TAG = '\\[US-[A-Z]+-\\d+#\\d+\\]';

describe('readPrSizing + resolveEffectiveMode', () => {
  test('(a) an absent block declares issue mode and resolves to issue with no reasons', () => {
    for (const config of [{}, { wave_scheduling: {} }]) {
      expect(resolveEffectiveMode(readPrSizing(config))).toEqual({ declared: 'issue', effective: 'issue', reasons: [] });
    }
  });

  test('(b) an empty block declares milestone but resolves to issue, naming each unmet condition', () => {
    const result = resolveEffectiveMode(readPrSizing(withBlock({})));
    expect(result.declared).toBe('milestone');
    expect(result.effective).toBe('issue');
    expect(result.reasons).toEqual([
      'grouping engine not active',
      'consumer_gate_ready is not true',
      'ac_tag_pattern is not set',
    ]);
  });

  test('(c) every config condition met still resolves to issue solely because the engine constant is off', () => {
    const result = resolveEffectiveMode(readPrSizing(withBlock({ consumer_gate_ready: true, ac_tag_pattern: TAG })));
    expect(result.declared).toBe('milestone');
    expect(result.reasons).toEqual(PR_SIZING_ENGINE_ACTIVE ? [] : ['grouping engine not active']);
    expect(result.effective).toBe(PR_SIZING_ENGINE_ACTIVE ? 'milestone' : 'issue');
  });

  test('an explicit issue mode stays issue whatever else is set', () => {
    const result = resolveEffectiveMode(readPrSizing(withBlock({ mode: 'issue', consumer_gate_ready: true, ac_tag_pattern: TAG })));
    expect(result).toEqual({ declared: 'issue', effective: 'issue', reasons: [] });
  });

  test('a partial weights block keeps the other defaults', () => {
    const sizing = readPrSizing(withBlock({ weights: { epic: 55 } }));
    expect(sizing.weights).toEqual({ ...PR_SIZING_DEFAULTS.weights, epic: 55 });
    expect(sizing.max_loc).toBe(PR_SIZING_DEFAULTS.max_loc);
  });

  test('(e) the defaults round-trip unchanged', () => {
    expect(readPrSizing(withBlock(PR_SIZING_DEFAULTS))).toEqual(PR_SIZING_DEFAULTS);
  });

  test('gate_tiers and ac_tag_pattern accept null and a list of tiers', () => {
    expect(readPrSizing(withBlock({ gate_tiers: null, ac_tag_pattern: null })).gate_tiers).toBeNull();
    expect(readPrSizing(withBlock({ gate_tiers: ['unit', 'e2e'] })).gate_tiers).toEqual(['unit', 'e2e']);
  });
});

describe('readPrSizing rejects a bad block with the full key path', () => {
  const cases: Array<[string, unknown, string]> = [
    ['a string where a positive integer belongs', { max_loc: '600' }, 'wave_scheduling.pr_sizing.max_loc: expected a positive integer, got "600"'],
    ['a zero cap', { max_files: 0 }, 'wave_scheduling.pr_sizing.max_files: expected a positive integer, got 0'],
    ['a negative weight', { weights: { epic: -1 } }, 'wave_scheduling.pr_sizing.weights.epic: expected a non-negative integer, got -1'],
    ['an unknown size_loc key', { size_loc: { q: 1 } }, 'wave_scheduling.pr_sizing.size_loc.q: unknown key'],
    ['an unknown pr_sizing key', { max_locc: 1 }, 'wave_scheduling.pr_sizing.max_locc: unknown key'],
    ['a pattern that does not compile', { ac_tag_pattern: '(' }, 'wave_scheduling.pr_sizing.ac_tag_pattern: not a valid regular expression'],
    ['a mode outside issue and milestone', { mode: 'both' }, 'wave_scheduling.pr_sizing.mode: expected "issue" or "milestone", got "both"'],
    ['a non-boolean gate flag', { consumer_gate_ready: 'yes' }, 'wave_scheduling.pr_sizing.consumer_gate_ready: expected a boolean, got "yes"'],
    ['a non-object block', 'milestone', 'wave_scheduling.pr_sizing: expected an object, got "milestone"'],
  ];
  for (const [name, block, message] of cases) {
    test(name, () => {
      expect(() => readPrSizing(withBlock(block))).toThrow(message);
    });
  }
});
