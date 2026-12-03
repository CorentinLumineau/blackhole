import { describe, expect, test } from 'bun:test';
import {
  allowedHit,
  findRetiredKeyConsumers,
  readBaseTemplate,
  removedKeysFromTemplates,
  runChecks,
} from './checks/retired-config-keys.check.ts';

const TABLE = (keys: string[]): string =>
  `| Field | Required | Description |\n|-------|----------|-------------|\n` + keys.map((k) => `| \`${k}\` | no | desc |`).join('\n') + '\n\nNext section\n';

describe('removedKeysFromTemplates', () => {
  test('lists keys present in the base table and absent from the head table', () => {
    expect(removedKeysFromTemplates(TABLE(['repo', 'sleep_mode', 'kaizen.enabled']), TABLE(['repo', 'kaizen.enabled']))).toEqual([
      'sleep_mode',
    ]);
  });

  test('is empty when the head keeps every base key', () => {
    expect(removedKeysFromTemplates(TABLE(['repo']), TABLE(['repo', 'extra']))).toEqual([]);
  });
});

describe('findRetiredKeyConsumers', () => {
  const allow = [{ key: 'sleep_mode', path: 'src/references/decision-parking.md', reason: 'retired warning' }];

  test('flags a consumer of a removed key', () => {
    const hits = findRetiredKeyConsumers(['sleep_mode'], [{ path: 'src/agents/coordinator.md', text: 'read `sleep_mode` from config\n' }], allow);
    expect(hits).toEqual([{ key: 'sleep_mode', path: 'src/agents/coordinator.md', line: 1 }]);
  });

  test('allows an explicit leftover warning and ignores test files', () => {
    const hits = findRetiredKeyConsumers(
      ['sleep_mode'],
      [
        { path: 'src/references/decision-parking.md', text: 'A leftover `sleep_mode` block warns.\n' },
        { path: 'scripts/lib/campaign-status/run-state.test.ts', text: 'expect(cfg.sleep_mode).toBeUndefined();\n' },
      ],
      allow,
    );
    expect(hits).toEqual([]);
  });
});

describe('allowedHit', () => {
  test('matches on key and exact path', () => {
    expect(allowedHit({ key: 'sleep_mode', path: 'src/references/decision-parking.md', line: 12 }, [
      { key: 'sleep_mode', path: 'src/references/decision-parking.md', reason: 'x' },
    ])).toBe(true);
    expect(allowedHit({ key: 'sleep_mode', path: 'src/agents/coordinator.md', line: 1 }, [
      { key: 'sleep_mode', path: 'src/references/decision-parking.md', reason: 'x' },
    ])).toBe(false);
  });
});

describe('V-CONFIG-04 live template', () => {
  test('the check runs and, when origin/main is readable, reports no unallowlisted consumers', () => {
    const base = readBaseTemplate();
    expect(base === null || runChecks().every((c) => c.ok)).toBe(true);
  });
});
