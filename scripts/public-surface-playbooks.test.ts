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
