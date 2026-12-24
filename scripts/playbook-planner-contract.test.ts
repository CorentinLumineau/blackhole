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

const approved = { state: 'open', verdict: 'LGTM', mergeable: true, read_at: 'x' };

const plan = (issue: QueueIssue) => {
  const wave = planWave({
    campaigns: [{ repo: 'r', issues: { '1': issue } }],
    parallelMax: 4,
    pace: { verdict: 'ok', reasons: [], wake_at: null },
    usage: { verdict: 'GO', workers: 4, reasons: [], wake_at: null, hours_to_reset: null, weekly_fit: null },
    resource: { verdict: 'go', batch_size: 4, reasons: [] },
  } as unknown as WaveInput);
  return { steps: wave.units.map((u) => u.step), actions: wave.actions.map((a) => a.action) };
};
const plannedSteps = (issue: QueueIssue) => plan(issue).steps;

const dispatch = ref('orchestrator-dispatch.md');

describe('environmental_blocker branch', () => {
  const branch = between(dispatch, '**`environmental_blocker` branch**', '**`dispatch_refused` branch**');

  test('leaves the entry where the next wave plans the retry, with or without a pull request', () => {
    const entry = { status: written(branch, 'status'), notes: written(branch, 'notes'), phase: 'implement', route: {}, pareto: { gain: 5, effort: 2, priority: 45 } } as QueueIssue;
    expect(entry.notes).toStartWith('environmental-blocker:');
    expect(plannedSteps(entry)).toEqual(['implement']);
    expect(plannedSteps({ ...entry, pr: 7, pr_facts: { state: 'open', verdict: 'NEEDS_CHANGES', mergeable: true, read_at: 'x' } })).toEqual(['fix-round']);
  });

  test('keeps the drain token of an approved pull request, so the same step is retried', () => {
    const notes = /\(`(environmental-blocker:[^`]+)`\)/.exec(branch)?.[1];
    expect(plannedSteps({ status: 'ready', phase: 'implement', pr: 7, route: {}, notes, pr_facts: approved } as QueueIssue)).toEqual(['ci-fix']);
  });

  test('has a count that ends the retries in an owner wait, defined where the counter is', () => {
    const stop = branch.slice(branch.search(/3\s+returns/));
    const entry = { status: written(stop, 'status'), notes: written(stop, 'notes'), phase: 'implement' } as QueueIssue;
    expect(entry.status).toBe('blocked');
    expect(waitReason(entry, { '1': entry }, null).owner).toBe(true);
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
    const entry = { status: written(loop, 'status') ?? 'ready', phase: 'implement', pr: 7, route: {}, notes, pr_facts: approved } as QueueIssue;
    expect(plannedSteps(entry)).toEqual(['ci-fix']);
    // The token alone asks for the fix, so it has to be cleared once the fix is in.
    expect(plan({ ...entry, notes: null })).toEqual({ steps: [], actions: ['merge-gate'] });
  });

  test('the merge gate says when a token is cleared', () => {
    const tokens = between(ref('merge-gate.md'), '## Refusal note tokens', '\n## ');
    expect(tokens).toMatch(/finished step clears the token/);
    expect(tokens).toMatch(/`ci-red` is also cleared when/);
  });
});

test('--abandon parks a dirty worktree under a note that waits on the owner', () => {
  const note = /--to blocked --notes "([^"]+)"/.exec(between(ref('phase-stop.md'), '## `--abandon` tier', '\n## '))?.[1];
  expect(note).toContain('<worktree path>');
  const entry = { status: 'blocked', phase: 'implement', notes: note } as QueueIssue;
  expect(waitReason(entry, { '1': entry }, null).owner).toBe(true);
});

test('commits of a stopped worker are pushed only after the claim check, and a lost claim parks the issue for the owner', () => {
  const unpushed = between(ref('recovery-protocol.md'), '**Unpushed** when', '\n---');
  const check = unpushed.indexOf('claim.ts --check');
  expect(check).toBeGreaterThan(-1);
  expect(check).toBeLessThan(unpushed.indexOf('push-recovered.ts'));
  expect(unpushed.slice(unpushed.indexOf('On `LOST`'))).toMatch(/do not push, keep the worktree and use §7/);
  const notes = written(between(ref('recovery-protocol.md'), '## §7 Coordinator escalation', '\n---'), 'notes');
  const entry = { status: 'blocked', phase: 'implement', notes } as QueueIssue;
  expect(waitReason(entry, { '1': entry }, null).owner).toBe(true);
});

test('--abandon checks the claim of every issue and releases none that is lost', () => {
  const abandon = between(ref('phase-stop.md'), '## `--abandon` tier', '\n## ');
  expect(abandon).toMatch(/run `claim\.ts --check` once, even with\s+nothing to push/);
  expect(abandon).toMatch(/answered `LOST` out of both releases/);
  expect(between(dispatch, '**Release.**', '\n\n')).toMatch(/Never release an issue\s+whose check answered `LOST`/);
});
