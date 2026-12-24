import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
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

describe('finding locations', () => {
  // The ledger drops a finding whose code, file, line and issue match an open row.
  test.each(readdirSync(HUNT).filter((f) => f.endsWith('.md')))('%s gives two heuristics two dedup keys', (name) => {
    const keys = locations(guide(name)).map(([, file, line]) => `${file.replace('workflow/pipeline', 'workflow')} | ${line}`);
    expect(keys.filter((k, i) => keys.indexOf(k) !== i)).toEqual([]);
  });

  test.each([
    ['retrospective.md', 'Recurring V-code clusters', 1, 'V-code'],
    ['backlog.md', 'Stale referent', 2, 'issue number'],
  ] as const)('%s: two "%s" findings with one path have two keys', (name, heuristic, cell, part) => {
    expect(locations(guide(name)).find(([h]) => h === heuristic)![cell]).toContain(part);
  });
});

test('the journeys check reads the file the scaffold writes', () => {
  const text = guide('ux-coherence.md');
  expect(text).toContain(`\`${JOURNEYS_DOC_REL_PATH.replaceAll('\\', '/')}\``);
  expect(text).not.toContain('at the repo root. **First check');
});

test('an absent docs_governance block leaves the artifact parity check on', () => {
  expect(writeGovernanceActive(undefined)).toBe(true);
  expect(guide('parity.md')).toContain('an absent block is on');
  expect(guide('parity.md')).not.toMatch(/absent block\/`false`/);
});
