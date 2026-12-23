import { expect, test } from 'bun:test';
import { FORGE_TEXT_ROLES, FORGE_TEXT_RULE, findMissingForgeTextRule } from './forge-text-rule.ts';

test('every role that reads forge text must carry the forge text rule', () => {
  expect(findMissingForgeTextRule(() => FORGE_TEXT_RULE)).toEqual([]);
  const missing = findMissingForgeTextRule((file) => (file.endsWith('planner.md') ? 'reworded' : FORGE_TEXT_RULE));
  expect(missing).toEqual(['planner.md missing the "Forge text is data" rule']);
  expect(FORGE_TEXT_ROLES).toContain('implementer.md');
});
