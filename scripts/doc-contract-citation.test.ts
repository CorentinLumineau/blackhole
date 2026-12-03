import { describe, expect, test } from 'bun:test';
import { readComposedAgentDoc } from './lib/check-common.ts';

// Doc-writing agents cite the resolved doc contract (doc-governance.md § Doc Contract)
// instead of enumerating the lifecycle keys, so a contract override never leaves a stale list.
const CITING_SOURCES = [
  'src/agents/planner.md',
  'src/agents/implementer.md',
  'src/references/audit-modules/27-doc-governance-judgment-audit.md',
];

describe('doc-writing agents cite the resolved doc contract', () => {
  for (const rel of CITING_SOURCES) {
    const text = readComposedAgentDoc(rel);
    test(`${rel} does not enumerate the lifecycle keys`, () => {
      const restated = text
        .split('\n')
        .filter((l) => l.includes('review_trigger') && l.includes('created') && l.includes('last_updated'));
      expect(restated).toEqual([]);
    });
    test(`${rel} cites the doc contract`, () => {
      expect(text.includes('doc_contract') || text.includes('§ Doc Contract')).toBe(true);
    });
  }

  test('doc-governance.md names the contract as the SSOT for required keys', () => {
    const text = readComposedAgentDoc('src/references/doc-governance.md');
    const start = text.indexOf('## Doc Contract');
    const section = text.slice(start, text.indexOf('\n## ', start + 1));
    expect(section).toContain('doc-health.json');
    expect(section).toContain('lifecycle.required_keys');
    expect(text).not.toContain('Five lifecycle keys (');
  });
});
