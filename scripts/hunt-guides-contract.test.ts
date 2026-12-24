import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { JOURNEYS_DOC_REL_PATH } from './lib/companion-file-sync.ts';
import { writeGovernanceActive } from './lib/merge-gate/review-artifact.ts';

const HUNT = join(import.meta.dir, '..', 'src', 'references', 'hunt');
const guide = (name: string) => readFileSync(join(HUNT, name), 'utf8');

/** `[heuristic, file, line]` of each row under § Finding file/line convention; empty for a guide without the table. */
const locations = (text: string) =>
  (text.split('## Finding file/line convention')[1]?.split('\n## ')[0] ?? '')
    .split('\n')
    .filter((l) => /^\|(?! Heuristic|-)/.test(l))
    .map((l) => l.split('|').slice(1, 4).map((cell) => cell.trim()));

const lineOf = (name: string, heuristic: string) => locations(guide(name)).find(([h]) => h.startsWith(heuristic))![2].replaceAll('`', '');

// The ledger drops a finding whose code, file, line and issue match an open row.
describe('finding locations', () => {
  test('two whole-file gaps of one workflow differ, and neither is a real line', () => {
    const lines = ['Missing concurrency', 'Missing `permissions:`'].map((h) => Number(lineOf('ci.md', h)));
    expect(new Set(lines).size).toBe(2);
    for (const line of lines) expect(line).toBeLessThan(1);
  });

  test('the location of a V-code cluster names the V-code, in the table and in the example', () => {
    const text = guide('retrospective.md');
    expect(locations(text).find(([h]) => h === 'Recurring V-code clusters')![1]).toMatch(/#V-[A-Z]+-\d+/);
    expect(text).toContain('`file: "<shared-dir-prefix>/#<V-code>"`');
    expect(text).not.toContain('"<shared-dir-prefix>/"');
  });

  test('the three backlog findings about one issue differ', () => {
    expect(['Duplicate', 'Stale', 'Low-information'].map((h) => lineOf('backlog.md', h))).toEqual(['<higher-number>', '1', '0']);
    expect(guide('backlog.md')).toContain('**Finding location**: `file: "issue:<number>"`, `line: 1`');
  });

  test('the hunter contract folds two gaps on one line into one finding', () => {
    expect(guide('ci.md')).toMatch(/two gaps on one line [^.]*are\s+one finding/);
    const schemas = readFileSync(join(HUNT, '..', 'worker-schemas.md'), 'utf8').split('### Finding shape (Hunter)')[1].split('\n## ')[0];
    expect(schemas).toMatch(/same `file` and `line` are one finding/);
  });
});

test('the journeys check reads the file the scaffold writes', () => {
  const text = guide('ux-coherence.md');
  expect(text).toContain(`\`${JOURNEYS_DOC_REL_PATH.replaceAll('\\', '/')}\``);
  expect(text).not.toContain('at the repo root. **First check');
});

test('an absent docs_governance block leaves the parity checks on', () => {
  expect(writeGovernanceActive(undefined)).toBe(true);
  expect(guide('parity.md')).toContain('an absent block is on');
  expect(guide('parity.md')).not.toMatch(/absent block\/`false`/);
  // Both gated heuristics say what the key resolves to, not only that it is set.
  expect(guide('parity.md').match(/`docs_governance\.enabled`\s+resolves to `true`/g)).toHaveLength(2);
});
