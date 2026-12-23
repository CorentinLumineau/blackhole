import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { LIVE_LISTS, filledLists, findExceptionErrors } from './checks/exceptions.check.ts';
import { declaredLists } from './lib/baseline-launch.ts';
import { withTempDir } from './lib/test-fixtures.ts';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');

describe('V-EXCEPT-01 on this repository', () => {
  test('every exception is registered', () => {
    // A day before every end date: the real day is for the check, not for this test.
    expect(findExceptionErrors(REPO_ROOT, '2000-01-01')).toEqual([]);
  });

  test('no two registered lists share a name, since a row gives the name only', () => {
    expect(new Set(LIVE_LISTS.map((l) => l.list)).size).toBe(LIVE_LISTS.length);
  });

  test('each registered list is in the file it names', () => {
    for (const { list, file } of LIVE_LISTS) expect({ list, declared: declaredLists(fs.readFileSync(path.join(REPO_ROOT, file), 'utf-8')).has(list) }).toEqual({ list, declared: true });
  });

  test('each registered list has a key of its own for every entry', () => {
    for (const { list, keys } of LIVE_LISTS) expect({ list, distinct: new Set(keys).size }).toEqual({ list, distinct: keys.length });
  });
});

test('filledLists reads the lists of scripts that are no tests', () => {
  withTempDir('filled-lists', (dir) => {
    fs.mkdirSync(path.join(dir, 'scripts/lib'), { recursive: true });
    const list = (name: string): string => `export const ${name} = ['a.ts'];\n`;
    fs.writeFileSync(path.join(dir, 'scripts/lib/a.ts'), `${list('A_ALLOWLIST')}const B_BASELINE: string[] = [];\n`);
    fs.writeFileSync(path.join(dir, 'scripts/lib/a.test.ts'), list('C_ALLOWLIST'));
    expect(filledLists(dir)).toEqual(['scripts/lib/a.ts A_ALLOWLIST']);
  });
});

test('ADR-141 says what counts as an exception and what does not', () => {
  const adr = fs.readFileSync(path.join(REPO_ROOT, 'documentation/decisions/ADR-141-exceptions-carry-an-approver-and-an-end-date.md'), 'utf-8');
  expect(adr).toContain('**An exception** is an entry that lets one named file, code or item pass a check that would refuse it');
  for (const kind of ['The module a rule designates', 'What a check never reads', 'A list with its own ratchet', 'A fact about something outside this repository']) expect(adr).toContain(`**${kind}.**`);
});
