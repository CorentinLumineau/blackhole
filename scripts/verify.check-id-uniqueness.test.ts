import { describe, expect, test } from 'bun:test';
import * as path from 'path';
import { discoverCheckModules } from './verify.ts';
import { root } from './lib/build/paths.ts';

// verify.ts aborts when two check modules emit one id. Running every runChecks() (build skipped)
// reproduces that loop locally; only the ids are asserted, never the pass/fail of other checks.
const CHECKS_DIR = path.join(root, 'scripts', 'checks');

const collectIds = async (): Promise<Map<string, string[]>> => {
  const previous = process.env.VERIFY_SKIP_BUILD;
  process.env.VERIFY_SKIP_BUILD = '1';
  try {
    const owners = new Map<string, string[]>();
    for (const file of discoverCheckModules(CHECKS_DIR)) {
      const mod = await import(path.join(CHECKS_DIR, file));
      for (const { id } of mod.runChecks() as { id: string }[]) owners.set(id, [...(owners.get(id) ?? []), file]);
    }
    return owners;
  } finally {
    if (previous === undefined) delete process.env.VERIFY_SKIP_BUILD;
    else process.env.VERIFY_SKIP_BUILD = previous;
  }
};

describe('check id uniqueness across scripts/checks/*.check.ts', () => {
  test('no id is emitted by two check modules, and the harness ids stay distinct', async () => {
    const owners = await collectIds();
    const dupes = [...owners].filter(([, files]) => files.length > 1).map(([id, files]) => `${id}: ${files.join(', ')}`);
    expect(dupes).toEqual([]);
    expect(owners.get('V-CLAUDELEAK-01')).toEqual(['claude-leak.check.ts']);
    expect(owners.get('V-HARNESS-01')).toEqual(['playbook.check.ts']);
  });
});
