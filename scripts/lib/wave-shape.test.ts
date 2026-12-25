import { describe, expect, test } from 'bun:test';
import { chainFor, DEFAULT_CHAIN, ROUTE_CHAINS, STEP_WEIGHT, stepAfterPhase } from './wave-shape.ts';

describe('STEP_WEIGHT', () => {
  test('weighs every worker step, action and chain step', () => {
    expect(STEP_WEIGHT).toEqual({
      router: 'light',
      review: 'light',
      'promote-artifact': 'light',
      'merge-gate': 'light',
      'fix-metadata': 'light',
      'fix-round': 'heavy',
      'ci-fix': 'heavy',
      rebase: 'heavy',
      brainstorm: 'light',
      design: 'light',
      investigate: 'light',
      research: 'light',
      plan: 'light',
      implement: 'heavy',
      'implement-docs': 'light',
      audit: 'light',
    });
  });
});

describe('ROUTE_CHAINS', () => {
  test.each([
    ['needs_brainstorm', { needs_brainstorm: true }, ['brainstorm', 'design', 'plan', 'implement', 'review']],
    ['needs_design', { needs_design: true }, ['design', 'plan', 'implement', 'review']],
    ['a design confidence below the threshold', { needs_design: false, confidence: { design: 55 } }, ['design', 'plan', 'implement', 'review']],
    ['a design confidence at the threshold', { needs_design: false, confidence: { design: 70 } }, ['plan', 'implement', 'review']],
    ['needs_investigation', { needs_investigation: true }, ['investigate', 'plan', 'implement', 'review']],
    ['needs_research', { needs_research: true }, ['research', 'plan', 'implement', 'review']],
    ['task_type docs', { task_type: 'docs' }, ['plan', 'implement-docs', 'review']],
    ['plan_mode skip', { plan_mode: 'skip' }, ['plan', 'implement', 'review']],
    ['default feature', { task_type: 'feature' }, ['plan', 'implement', 'review']],
    ['default bugfix', { task_type: 'bugfix' }, ['plan', 'implement', 'review']],
    ['no route', {}, ['plan', 'implement', 'review']],
  ] as const)('%s', (_name, route, steps) => {
    expect(chainFor(route)).toEqual({ park: null, steps });
  });

  test('design, docs and investigation chains differ from the default chain', () => {
    for (const route of [{ needs_design: true }, { task_type: 'docs' }, { needs_investigation: true }]) {
      expect(chainFor(route).steps).not.toEqual(DEFAULT_CHAIN);
    }
  });

  test('first match wins: a park flag outranks design, brainstorm outranks design', () => {
    expect(chainFor({ needs_design: true, needs_brainstorm: true }).steps[0]).toBe('brainstorm');
    expect(chainFor({ needs_design: true, task_type: 'docs' }).steps[0]).toBe('design');
  });

  test('an audit entry has its own one-step chain, unless its route parks it', () => {
    expect(chainFor({ needs_design: true }, 'audit')).toEqual({ park: null, steps: ['audit'] });
    expect(chainFor({ needs_split: true }, 'audit')).toEqual({ park: 'needs_split: park', steps: [] });
    expect(stepAfterPhase(['audit'], 'handle')).toBe('audit');
  });

  test.each([['needs_split'], ['needs_clarification']])('%s parks with no chain', (flag) => {
    expect(chainFor({ [flag]: true, needs_design: true })).toEqual({ park: `${flag}: park`, steps: [] });
  });

  test('every chain step has a STEP_WEIGHT', () => {
    for (const row of ROUTE_CHAINS) for (const step of row.steps) expect(STEP_WEIGHT[step]).toBeDefined();
    for (const step of DEFAULT_CHAIN) expect(STEP_WEIGHT[step]).toBeDefined();
  });
});

describe('stepAfterPhase', () => {
  test('a phase picks the first chain step at or after it', () => {
    expect(stepAfterPhase(DEFAULT_CHAIN, 'handle')).toBe('plan');
    expect(stepAfterPhase(DEFAULT_CHAIN, undefined)).toBe('plan');
    expect(stepAfterPhase(DEFAULT_CHAIN, 'implement')).toBe('implement');
    expect(stepAfterPhase(DEFAULT_CHAIN, 'review')).toBe('review');
    expect(stepAfterPhase(['design', 'plan', 'implement', 'review'], 'plan')).toBe('design');
  });
  test('a phase past every step has no next step', () => {
    expect(stepAfterPhase(DEFAULT_CHAIN, 'loop')).toBeNull();
    expect(stepAfterPhase([], 'handle')).toBeNull();
  });
});
