import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { findUnregisteredConfigKeys, flattenConfigKeys, parseConfigTemplateKeys } from './checks/config-registration.check.ts';
import { PR_SIZING_DEFAULTS } from './lib/pr-sizing.ts';

const root = join(import.meta.dir, '..');
const read = (relative: string) => readFileSync(join(root, relative), 'utf8');
const ref = (name: string) => read(join('src', 'references', name));

const section = (doc: string, heading: string) => {
  const start = doc.indexOf(heading);
  expect(start).toBeGreaterThan(-1);
  const rest = doc.slice(start + heading.length);
  const next = rest.search(/\n#{2,3} /);
  return next === -1 ? rest : rest.slice(0, next);
};

describe('config-template registers every pr_sizing key the reader defaults', () => {
  const template = ref('config-template.md');

  test('no default key is unregistered', () => {
    const keys = flattenConfigKeys({ wave_scheduling: { pr_sizing: PR_SIZING_DEFAULTS } });
    expect(findUnregisteredConfigKeys(keys, parseConfigTemplateKeys(template))).toEqual([]);
  });

  test('the mode row states the effective-mode rule', () => {
    const row = template.split('\n').find((line) => line.startsWith('| `wave_scheduling.pr_sizing.mode`'));
    expect(row).toContain('effective');
    expect(row).toContain('consumer_gate_ready');
  });
});

describe('queue-dag registers the grouping queue fields', () => {
  const queueDag = ref('queue-dag.md');
  const fields = section(queueDag, '**Per-issue fields**');
  const types = read('scripts/lib/campaign-status/types.ts');
  const queueIssue = types.slice(types.indexOf('export type QueueIssue'), types.indexOf('export type QueueJson'));

  for (const name of ['group_id', 'group_lead', 'group_members', 'milestone_plan_id']) {
    test(`${name} is a Field rules row and a QueueIssue property`, () => {
      expect(fields).toContain(`| \`${name}\` |`);
      expect(queueIssue).toMatch(new RegExp(`^\\s+${name}\\?:`, 'm'));
    });
  }
});

describe('queue-dag Steps 4-5 name the sizing switch', () => {
  const body = section(ref('queue-dag.md'), '### Steps 4-5');

  test('ties parallel_max dispatch to pr_sizing.mode', () => {
    expect(body).toContain('pr_sizing');
    expect(body).toContain('parallel_max');
  });

  // The milestone that makes one of these true replaces its todo with a real test.
  test.todo('Step 5 orders groups, not issues, when the engine is active');
  test.todo('issue-splitting.md states the revert-unit rule');
  test.todo('the router can answer needs_split');
});
