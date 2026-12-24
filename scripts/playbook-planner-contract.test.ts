import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { waitReason } from './lib/campaign-status/blocked-classes.ts';
import type { QueueIssue } from './lib/campaign-status/types.ts';
import { planWave, type WaveInput } from './lib/pareto-order.ts';

// The playbooks tell the orchestrator which status and note to write; the planner decides from them what runs next.
// Each case reads the instruction from the playbook and asks the planner what it does with it.

const ref = (name: string) => readFileSync(join(import.meta.dir, '..', 'src', 'references', name), 'utf8');

/** The text from `from` up to the next `to`. */
const between = (doc: string, from: string, to: string) => {
  const start = doc.indexOf(from);
  expect(start).toBeGreaterThan(-1);
  return doc.slice(start, doc.indexOf(to, start + from.length));
};

/** The backticked value a playbook gives to a queue field: `status: ready` or `notes: "ci-red"`. */
const written = (text: string, field: string) => new RegExp(`\`${field}:\\s*"?([^"\`]+)"?\``).exec(text)?.[1];

const plannedSteps = (issue: QueueIssue) =>
  planWave({
    campaigns: [{ repo: 'r', issues: { '1': issue } }],
    parallelMax: 4,
    pace: { verdict: 'ok', reasons: [], wake_at: null },
    usage: { verdict: 'GO', workers: 4, reasons: [], wake_at: null, hours_to_reset: null, weekly_fit: null },
    resource: { verdict: 'go', batch_size: 4, reasons: [] },
  } as unknown as WaveInput).units.map((u) => u.step);

const dispatch = ref('orchestrator-dispatch.md');

describe('environmental_blocker branch', () => {
  const branch = between(dispatch, '**`environmental_blocker` branch**', '**`dispatch_refused` branch**');

  test('leaves the entry where the next wave plans the retry, with or without a pull request', () => {
    const entry = { status: written(branch, 'status'), notes: written(branch, 'notes'), phase: 'implement', route: {}, pareto: { gain: 5, effort: 2, priority: 45 } } as QueueIssue;
    expect(entry.notes).toStartWith('environmental-blocker:');
    expect(plannedSteps(entry)).toEqual(['implement']);
    expect(plannedSteps({ ...entry, pr: 7, pr_facts: { state: 'open', verdict: 'NEEDS_CHANGES', mergeable: true, read_at: 'x' } })).toEqual(['fix-round']);
  });

  test('has a count that ends the retries, defined where the counter is', () => {
    expect(branch).toMatch(/3\s+returns/);
    expect(between(ref('checkpoint-protocol.md'), '## Blocked-Iteration Counter', '\n## ')).toContain('`environmental_blocker`');
  });
});

describe('CI fix loop', () => {
  const loops = {
    'ci-diagnosis.md': between(ref('ci-diagnosis.md'), '## Fix-loop routing', '\n## '),
    'orchestrator-dispatch.md': between(dispatch, '## CI Failure Diagnosis Dispatch', '\n## '),
  };

  test.each(Object.entries(loops))('%s writes the note that plans the CI fix of an approved pull request', (_name, loop) => {
    const notes = written(loop, 'notes');
    const entry = { status: 'ready', phase: 'implement', pr: 7, route: {}, notes, pr_facts: { state: 'open', verdict: 'LGTM', mergeable: true, read_at: 'x' } } as QueueIssue;
    expect(plannedSteps(entry)).toEqual(['ci-fix']);
  });

  test('the merge gate says when a token is cleared', () => {
    expect(between(ref('merge-gate.md'), '## Refusal note tokens', '\n## ')).toMatch(/clears? (it|the token)/);
  });
});

test('--abandon parks a dirty worktree under a note that waits on the owner', () => {
  const note = /--to blocked --notes ([\w-]+)/.exec(between(ref('phase-stop.md'), '## `--abandon` tier', '\n## '))?.[1];
  const entry = { status: 'blocked', phase: 'implement', notes: note } as QueueIssue;
  expect(waitReason(entry, { '1': entry }, null).owner).toBe(true);
});
