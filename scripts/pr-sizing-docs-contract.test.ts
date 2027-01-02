import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findUnregisteredConfigKeys, flattenConfigKeys, parseConfigTemplateKeys } from './checks/config-registration.check.ts';
import { PR_SIZING_CONFIG_DEFAULTS } from './lib/pr-sizing.ts';
import { validateStateWrite } from './lib/state-write-guard.ts';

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

  test('no key the reader reads is unregistered', () => {
    const keys = flattenConfigKeys({ wave_scheduling: { pr_sizing: PR_SIZING_CONFIG_DEFAULTS } });
    expect(findUnregisteredConfigKeys(keys, parseConfigTemplateKeys(template))).toEqual([]);
  });

  test('the mode row states the effective-mode rule', () => {
    const row = template.split('\n').find((line) => line.startsWith('| `wave_scheduling.pr_sizing.mode`'));
    expect(row).toContain('effective');
    expect(row).toContain('consumer_gate_ready');
  });
});

describe('planner keeps a protected group member in the plan', () => {
  test('both solo findings are returned, not fixed', () => {
    const row = read('src/agents/planner.md').split('\n').find((line) => line.includes('**Group plan (`## Issues` present)**'));
    for (const finding of ['solo-path', 'solo-label']) expect(row?.split('except').at(1)).toContain(finding);
  });
});

describe('merge-gate documents batched verification', () => {
  const body = section(ref('merge-gate.md'), '## 9. Batched verification');

  test('names both opt-in keys and the script', () => {
    for (const needle of ['batch_verify', 'batch_gate_allows', 'merge-batch.ts']) expect(body).toContain(needle);
  });

  test('states the stale-verdict guard', () => {
    expect(body).toContain('Stale-verdict guard');
    expect(body).toContain('head SHA');
  });

  test('pins the integration base and covers gate dropout', () => {
    expect(body).toContain('integration_base_sha');
    expect(body).toContain('Integration-base guard');
    expect(body).toContain('Gate-dropout guard');
    expect(body).toContain('merge-batch.ts dropout');
  });

  test('phase-loop points steps 1-2 at it', () => {
    expect(ref('phase-loop.md')).toContain('merge-gate.md` § 9');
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

describe('the group plan shape is documented', () => {
  test('queue-dag and plan-template both name ## Issues and group-check.ts', () => {
    for (const name of ['queue-dag.md', 'plan-template.md']) {
      expect(ref(name)).toContain('## Issues');
      expect(ref(name)).toContain('group-check.ts');
    }
  });

  test('plan-template no longer offers a second per-member format', () => {
    expect(ref('plan-template.md')).not.toContain('## [Group plans only] Member Criteria');
  });
});

describe('queue-dag Steps 4-5 name the sizing switch', () => {
  const body = section(ref('queue-dag.md'), '### Steps 4-5');

  test('ties parallel_max dispatch to pr_sizing.mode', () => {
    expect(body).toContain('pr_sizing');
    expect(body).toContain('parallel_max');
  });

  test('Step 5 orders groups, not issues, in effective milestone mode', () => {
    expect(body).toContain('proposeGroups');
    expect(body).toContain('one slot');
  });
});

describe('epic orchestration treats the milestone as the unit', () => {
  const epic = ref('epic-orchestration.md');
  const body = section(epic, '## 7. Milestones as the unit');

  test('the section names the id, stacking and issue-mode fallback', () => {
    for (const needle of ['milestone_plan_id', 'stack_on', 'mode: issue', 'scripts/epic-milestones.ts']) expect(body).toContain(needle);
  });

  test('sections 4 and 5 point at it without renumbering', () => {
    expect(section(epic, '## 4. Wave scheduling')).toContain('§ 7');
    expect(section(epic, '## 5. Implement children')).toContain('§ 7');
    expect(epic).toContain('## 6. Parent closure');
  });

  test('the queue-dag row says the planner return feeds the orchestrator write', () => {
    const row = ref('queue-dag.md').split('\n').find((line) => line.startsWith('| `milestone_plan_id` |'));
    expect(row).toContain('planner');
    expect(row).toContain('orchestrator');
  });

  test('the standard-track module names the script', () => {
    expect(ref('planner-tracks/02-standard-track.md')).toContain('scripts/epic-milestones.ts');
  });
});

describe('consumer gate contract is documented', () => {
  const runbook = read('documentation/runbooks/pr-sizing-consumer-gate.md');

  test('the runbook links monorepo 6110 and names the attestation keys', () => {
    expect(runbook).toContain('monorepo/issues/6110');
    for (const key of ['consumer_gate_ready', 'ac_tag_pattern', 'gate_tiers']) expect(runbook).toContain(key);
  });

  test('config-template points at the runbook from consumer_gate_ready', () => {
    const row = ref('config-template.md').split('\n').find((line) => line.startsWith('| `wave_scheduling.pr_sizing.consumer_gate_ready`'));
    expect(row).toContain('pr-sizing-consumer-gate.md');
  });

  test('queue-dag batch selection names escape-rate status data', () => {
    expect(ref('queue-dag.md')).toContain('pr_sizing_escape');
    expect(ref('queue-dag.md')).toContain('pr-sizing-consumer-gate.md');
  });
});

describe('splitting follows the revert unit, not size', () => {
  const splitting = ref('issue-splitting.md');
  const epic = ref('epic-orchestration.md');
  const router = ref('../agents/router.md');
  const handle = ref('phase-handle.md');

  test('issue-splitting.md states the revert-unit rule and that size alone never splits', () => {
    expect(splitting).toContain('separately-revertable');
    expect(splitting).toMatch(/size alone/i);
    expect(splitting).toContain('pr-sizing-consumer-gate.md');
  });

  test('issue-splitting.md no longer lists a size or duration split trigger', () => {
    const triggers = section(splitting, '## Split triggers');
    expect(triggers).not.toMatch(/~400|>1 day|would be huge/);
  });

  test('epic detection does not fire on a size label or an LOC estimate', () => {
    const detect = section(epic, '## 1. Detect epic');
    expect(detect).not.toMatch(/Labelled `size:l`/);
    expect(detect).not.toMatch(/~400 LOC|too big for one comfortable review/);
    expect(detect).toContain('separately-revertable');
  });

  test('the router answers needs_split from separately-revertable concerns, not size', () => {
    const body = section(router, '### needs_split classification');
    expect(body).toContain('separately-revertable');
    expect(body).toMatch(/`size:xl`[^\n]*single concern[^\n]*`false`/);
    expect(body).toMatch(/size label|LOC/);
  });

  // Each line of these texts that tells an agent when to split, or what may proceed unsplit.
  test.each([
    ['blackhole-protocol.md', /^- Split when .*$/m],
    ['blackhole-protocol.md', /^- Auto-proceed only when .*$/m],
    ['campaign-prompt.md', /^- Split into child issues .*$/m],
    ['phase-plan.md', /^ ## Scope growth\n \n.*\n.*$/m],
    ['clarify-gates.md', /^4\. .*issue-splitting\.md.*$/m],
    ['issue-splitting.md', /^Labels: target .*$/m],
    ['epic-orchestration.md', /^- Target `size:s` .*$/m],
    ['../../documentation/architecture/adaptive-routing.md', /^\|.*\| `needs_split` \|.*$/m],
  ])('%s: the line %p splits on separately-revertable concerns, not on size', (file, line) => {
    const text = line.exec(ref(file))?.[0] ?? '';
    expect(text).toMatch(/separately-revertable concern/);
    expect(text).not.toMatch(/reviewable PR|too large|too big/);
  });

  test('phase-handle.md does not route size:l/xl straight into the epic runbook', () => {
    expect(handle).not.toMatch(/Epic-shaped \/ size:l\/xl/);
    expect(handle).not.toMatch(/`size:l` \/ `size:xl` \/ epic-shaped/);
  });
});

describe('queue-dag documents milestone planning', () => {
  const queueDag = ref('queue-dag.md');

  test('the initiatives row names the dropped field', () => {
    const row = queueDag.split('\n').find((line) => line.startsWith('| `initiatives` |'));
    expect(row).toContain('dropped');
  });

  test.each(['milestone-mismatch', '--record-milestones', 'as one unit'])('the wave section names %s', (term) => {
    expect(queueDag).toContain(term);
  });

  test('the sample Schema JSON documents initiatives, dropped, initiative/milestone_id and passes validateStateWrite', () => {
    const schemaSection = section(queueDag, '## Schema');
    const match = schemaSection.match(/```json\n([\s\S]*?)\n```/);
    expect(match).not.toBeNull();
    const raw = match![1];
    const parsed = JSON.parse(raw) as {
      initiatives?: Record<string, { milestones?: Array<{ dropped?: unknown[] }> }>;
      issues?: Record<string, { initiative?: string; milestone_id?: string }>;
    };

    const initiatives = Object.values(parsed.initiatives ?? {});
    expect(initiatives.length).toBeGreaterThan(0);
    const hasDropped = initiatives.some((ini) =>
      (ini.milestones ?? []).some((m) => Array.isArray(m.dropped) && m.dropped.length > 0),
    );
    expect(hasDropped).toBe(true);

    const hasClaimedIssue = Object.values(parsed.issues ?? {}).some(
      (issue) => typeof issue.initiative === 'string' && typeof issue.milestone_id === 'string',
    );
    expect(hasClaimedIssue).toBe(true);

    const dir = mkdtempSync(join(tmpdir(), 'queue-dag-schema-'));
    try {
      const tmpPath = join(dir, 'queue.json.tmp');
      writeFileSync(tmpPath, raw, 'utf8');
      expect(validateStateWrite({ tmpPath, livePath: null, entityKey: 'issues' })).toEqual({ ok: true });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
