import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';

const read = (rel: string): string => fs.readFileSync(path.resolve(import.meta.dirname, '..', rel), 'utf-8');

/** The text from `start` up to the next `end`, with line breaks folded. */
const between = (text: string, start: string, end: string): string => {
  const from = text.indexOf(start);
  expect(from).toBeGreaterThanOrEqual(0);
  return text.slice(from, text.indexOf(end, from + start.length)).replace(/\s+/g, ' ');
};

describe('planner.md, step 7', () => {
  const step = between(read('src/agents/planner.md'), '7. **Generate Plan Sections**', '\n8. ');

  test('one pilot module, then the rules drawn from it, then the others', () => {
    expect(step).toMatch(/starts with one pilot module, then writes down the rules drawn from it, and only then scales/);
  });

  test('a plan names public surface changes apart from internal ones', () => {
    expect(step).toMatch(/each change to the public surface \(`reviewer\.md` § Review Order: Public Surface First\) apart from the internal changes/);
  });
});

test('reviewer.md starts the review with the public surface, before the checklist', () => {
  const reviewer = read('src/agents/reviewer.md');
  const order = between(reviewer, '### Review Order: Public Surface First', '\n## ');
  expect(order).toContain('Review the public surface first, then the internals.');
  expect(order).toMatch(/what something outside a module depends on: exported names used elsewhere, command line flags, file schemas and config keys, worker return contracts/);
  expect(reviewer.indexOf('### Review Order: Public Surface First')).toBeLessThan(reviewer.indexOf('\n## Audit Checklist'));
});

test('doc-governance.md has a waiting document read again against the target branch before it merges', () => {
  const waiting = between(read('src/references/doc-governance.md'), '## Waiting Behind a Code Merge', '\n## ');
  expect(waiting).toMatch(/read the document again against `target_branch` and correct it before it merges/);
});

test('doc-governance.md keeps each spec and plan in a file of its own', () => {
  const naming = between(read('src/references/doc-governance.md'), '## Canonical Naming', '\n## ');
  expect(naming).toContain('A spec or a plan never shares a file with another concern');
});

describe('Claude Code entry command (#2955)', () => {
  test('every surface names the command that loads the skill, since the model cannot load it', () => {
    for (const rel of ['README.md', 'AGENTS.md', '.claude/CLAUDE.md', 'src/references/claude-code-native.md']) {
      expect({ rel, named: read(rel).includes('/blackhole:blackhole run') }).toEqual({ rel, named: true });
    }
    const quickstart = between(read('README.md'), '## Quickstart', '# Cursor');
    expect(quickstart).toContain('/blackhole:blackhole run');
    expect(quickstart).not.toMatch(/# Claude Code\s+\/goal/);
  });
});

test('coordinator.md syncs the forge after writing config.json and before the dashboard (#2955)', () => {
  const step = between(read('src/agents/coordinator.md'), '6. Copy the committed template', 'Before spawning the background');
  const order = ['.blackhole/config.json', 'scripts/forge-sync.ts', 'scripts/campaign-status.ts'].map((s) => step.indexOf(s));
  expect(order.every((i, n) => i >= 0 && (n === 0 || i > order[n - 1]))).toBe(true);
});

describe('the copyable config template (#2955)', () => {
  const doc = read('src/references/config-template.md');
  const block = JSON.parse(between(doc, 'Committed template:', '\n```\n').split('```json')[1]) as Record<string, unknown>;

  test('carries no example scope and no pr_sizing block, so a copy takes all open issues', () => {
    expect(Object.keys(block)).not.toContain('scope_milestone');
    expect(Object.keys(block)).not.toContain('scope_labels');
    expect(JSON.stringify(block)).not.toContain('pr_sizing');
  });

  test('the form says All open issues leaves both scope keys out', () => {
    const step = between(read('src/agents/coordinator.md'), '6. Copy the committed template', 'Before spawning the background');
    expect(step).toMatch(/All open issues.{0,80}leaves both `scope_milestone` and `scope_labels` out/);
  });
});

test('a ready autonomous design is still parked for one owner approval (ADR-069)', () => {
  const row = between(read('src/references/phase-plan.md'), '| Design track, autonomy gate ready', '\n|');
  expect(row).toMatch(/park.{0,40}one owner approval/i);
  expect(row).not.toContain('No AskQuestion');
});

test('an approved design goes to a planner without a track directive, then the planner gate', () => {
  const step = between(read('src/references/orchestrator-dispatch.md'), '## Design Autonomy Dispatch', '\n## Caller-side Design Fan-out');
  expect(step).toMatch(/spawn `planner` with no `track` directive.{0,80}design note/i);
  expect(step).toContain('Planner gate');
  expect(read('src/references/orchestrator-delegation.md')).not.toContain('never returns\n`status: ready`');
});

test('the audit route ends by blocking the queue entry on its draft pull request', () => {
  const stop = between(read('src/references/audit-route.md'), '5. **Stop**', '\n## ');
  expect(stop).toContain('`status: blocked`');
  expect(stop).toContain('`notes: awaiting-audit-pr #P`');
});

test('coordinator.md previews the scope with the real issue count', () => {
  expect(read('src/agents/coordinator.md')).toContain('scripts/forge-scope.ts list gh issue list --state open --limit 1000 --json number,title');
});

test('coordinator.md hands queue and ledger changes to the orchestrator', () => {
  const triage = between(read('src/agents/coordinator.md'), '1.  **Triaging New Directions**', '3.  **Status Requests**');
  expect(triage).not.toMatch(/log it as `status: open` in `findings-ledger.json`/);
  expect(triage).not.toMatch(/then clear the losing edge/);
  expect(triage).toMatch(/send the orchestrator.{0,80}ledger/i);
  expect(triage).toMatch(/send the orchestrator.{0,80}losing edge/i);
});

test('a design or concept approval is owner-gated and recorded through park and resolve', () => {
  const section = between(read('src/references/decision-parking.md'), '## Design and concept approvals', '\n## ');
  expect(section).toContain('ask --owner-gated');
  expect(section).toMatch(/`park`.{0,40}`resolve`/);
  expect(section).toMatch(/`Approve`.{0,80}`Revise`.{0,20}`Reject`/);
  expect(section).toContain('--gate mockup');
  expect(between(read('src/references/orchestrator-dispatch.md'), '## Design Autonomy Dispatch', '\n## Caller-side Design Fan-out')).toContain('§ Design and concept approvals');
});

test('a ready brainstorm still needs the owner approval that dispatch requires', () => {
  const row = between(read('src/references/phase-plan.md'), '| Brainstorm track', '\n\n');
  expect(row).toContain('recorded owner approval');
  expect(row).not.toContain('without a human gate, unlike');
});

test('an answered design gate is recorded before the orchestrator resumes', () => {
  expect(between(read('src/agents/coordinator.md'), '2.  **Resolving Blockers**', '3.  **Status Requests**')).toContain('§ Design and concept approvals');
  expect(between(read('src/references/orchestrator-dispatch.md'), '## Design-Approval Resume Dispatch', '\n## Kaizen')).toContain('§ Design and concept approvals');
});

test('config-template.md keeps a design approval owner-gated in mode full', () => {
  expect(read('src/references/config-template.md')).toContain('`full`: the agent decides split sign-offs, plan waivers and BLOCK remedies without a human gate; a design or concept approval stays owner-gated (`decision-parking.md` § Design and concept approvals, ADR-069)');
});
