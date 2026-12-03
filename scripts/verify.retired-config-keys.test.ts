import { describe, expect, test } from 'bun:test';
import { parseConfigTemplateKeys } from './checks/config-registration.check.ts';
import {
  allowedHit,
  evaluateRetiredConfigKeys,
  extractConfigKeyReads,
  findRetiredKeyConsumers,
  findUnlistedConfigKeyReads,
  parseRetiredKeysFile,
  runChecks,
} from './checks/retired-config-keys.check.ts';

const TABLE = (keys: string[]): string =>
  `| Field | Required | Description |\n|-------|----------|-------------|\n` + keys.map((k) => `| \`${k}\` | no | desc |`).join('\n') + '\n\nNext section\n';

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

describe('parseRetiredKeysFile', () => {
  test('reads a unique keys array', () => {
    expect(parseRetiredKeysFile({ keys: ['sleep_mode', 'entry_mode'] })).toEqual({ keys: ['sleep_mode', 'entry_mode'], allowlist: [] });
  });

  test('rejects a missing or duplicate keys array', () => {
    expect(parseRetiredKeysFile({})).toHaveProperty('error');
    expect(parseRetiredKeysFile({ keys: ['sleep_mode', 'sleep_mode'] })).toHaveProperty('error');
  });
});

describe('extractConfigKeyReads', () => {
  test('collects config.property paths and quoted dotted keys', () => {
    expect(extractConfigKeyReads('const n = config.usage_budget.max_workers;\nconst s = `kaizen.max_waves`;\n').sort()).toEqual([
      'kaizen.max_waves',
      'usage_budget.max_workers',
    ]);
  });
});

describe('evaluateRetiredConfigKeys', () => {
  const table = parseConfigTemplateKeys(TABLE(['repo', 'usage_budget.enabled']));

  test('fails if a retired key is still consumed', () => {
    const result = evaluateRetiredConfigKeys({
      tableKeys: table,
      retiredKeys: ['sleep_mode'],
      files: [{ path: 'src/agents/coordinator.md', text: 'read `sleep_mode` from config\n' }],
      allowlist: [],
    });
    expect(result.ok).toBe(false);
    expect(result.detail).toContain('sleep_mode at src/agents/coordinator.md:1');
  });

  test('fails if a key disappears from the table without being in the list', () => {
    const files = [{ path: 'scripts/lib/usage-budget.ts', text: 'const n = config.usage_budget.max_workers;\n' }];
    expect(findUnlistedConfigKeyReads(table, [], files)).toEqual([
      { key: 'usage_budget.max_workers', path: 'scripts/lib/usage-budget.ts', line: 1 },
    ]);
    const result = evaluateRetiredConfigKeys({ tableKeys: table, retiredKeys: [], files, allowlist: [] });
    expect(result.ok).toBe(false);
    expect(result.detail).toContain('usage_budget.max_workers');
    expect(result.detail).toContain('retired-config-keys.json');
  });

  test('passes when the missing table key is on the retired list and has no consumer', () => {
    const result = evaluateRetiredConfigKeys({
      tableKeys: table,
      retiredKeys: ['usage_budget.max_workers'],
      files: [{ path: 'scripts/lib/usage-budget.ts', text: 'const n = config.usage_budget.enabled;\n' }],
      allowlist: [],
    });
    expect(result).toEqual({ id: 'V-CONFIG-04', ok: true });
  });
});

describe('V-CONFIG-04 live inventory', () => {
  test('the committed retired list has no unallowlisted consumers and no unlisted reads', () => {
    expect(runChecks().every((c) => c.ok)).toBe(true);
  });
});
