import { describe, expect, test } from 'bun:test';
import {
  extractQuotedBranches,
  findFactsLiteralBumps,
  findMissingCriticalFiles,
  findSweepRetainConflicts,
  findUnscopedSweepACs,
  findVagueMitigations,
  PLAN_QUALITY_GATE_VAGUE_WORDS,
} from './plan-quality-gate.ts';

describe('findMissingCriticalFiles', () => {
  const existsIn = (real: Set<string>) => (p: string) => real.has(p);

  test('a fixture plan naming a nonexistent file is flagged', () => {
    const section = '## Critical Files\n- `src/lib/does-not-exist.ts`\n';
    expect(findMissingCriticalFiles(section, existsIn(new Set()))).toEqual([
      'src/lib/does-not-exist.ts',
    ]);
  });

  test('a fixture plan naming only files that exist is not flagged', () => {
    const section = '## Critical Files\n- `src/lib/db.ts`\n';
    expect(findMissingCriticalFiles(section, existsIn(new Set(['src/lib/db.ts'])))).toEqual([]);
  });

  test('mixed hit/miss returns only the miss', () => {
    const section = '## Critical Files\n- `src/lib/db.ts`\n- `src/lib/ghost.ts`\n';
    expect(findMissingCriticalFiles(section, existsIn(new Set(['src/lib/db.ts'])))).toEqual([
      'src/lib/ghost.ts',
    ]);
  });

  test('empty section returns []', () => {
    expect(findMissingCriticalFiles('## Critical Files\n...\n', existsIn(new Set()))).toEqual([]);
  });

  // Reviewer-reproduced false positive on PR #515: `V-SEC-03` and `npm audit` are not paths and
  // must never be reported as missing files just because the real path (`src/lib/db.ts`) exists.
  test('inline V-code and command citations in the same bullet are not reported as missing', () => {
    const section =
      '## Critical Files\n- `src/lib/db.ts` — auth client; requires `V-SEC-03` review and `npm audit`\n';
    expect(findMissingCriticalFiles(section, existsIn(new Set(['src/lib/db.ts'])))).toEqual([]);
  });

  test('default exists predicate resolves paths relative to the repo root', () => {
    const section = '## Critical Files\n- `package.json`\n- `scripts/lib/does-not-exist-3425.ts`\n';
    expect(findMissingCriticalFiles(section)).toEqual(['scripts/lib/does-not-exist-3425.ts']);
  });
});

describe('findVagueMitigations', () => {
  test('a fixture plan with a vague mitigation is flagged', () => {
    const section = '## Execution Strategy & Stop Conditions\n- Monitor the migration for errors.\n';
    expect(findVagueMitigations(section)).toEqual(['- Monitor the migration for errors.']);
  });

  test('a fixture plan with a concrete stop condition is not flagged', () => {
    const section =
      '## Execution Strategy & Stop Conditions\n- If the generated migration lacks column X, abort.\n';
    expect(findVagueMitigations(section)).toEqual([]);
  });

  test('a vague word paired with an explicit stop condition is not flagged', () => {
    const section =
      '## Execution Strategy & Stop Conditions\n- Watch for lock contention; if retries exceed 3, halt.\n';
    expect(findVagueMitigations(section)).toEqual([]);
  });

  test('multiple bullets: only the vague one is returned', () => {
    const section = [
      '## Execution Strategy & Stop Conditions',
      '- If schema migration lacks column X, abort.',
      '- Be careful with the rollout.',
      '- If lint fails, block the merge.',
      '',
    ].join('\n');
    expect(findVagueMitigations(section)).toEqual(['- Be careful with the rollout.']);
  });

  // Reviewer-reproduced false positive on PR #515: a long qualifying clause between the "if"
  // trigger and the "abort" stop verb (~145 chars) previously fell outside a fixed 80-char
  // proximity window, so the leading "Monitor" won and this fully concrete bullet was flagged.
  test('a long condition clause between trigger and stop verb is not flagged', () => {
    const bullet =
      '- Monitor the queue; if depth exceeds threshold sustained for more than five consecutive ' +
      'polling intervals across every shard in the cluster without any sign of drain, abort.';
    const section = `## Execution Strategy & Stop Conditions\n${bullet}\n`;
    expect(findVagueMitigations(section)).toEqual([]);
  });

  test('non-bullet lines are ignored and custom word lists are respected', () => {
    const section = 'Monitor prose line\n* Double-check the migration.\n';
    expect(findVagueMitigations(section, ['double-check'])).toEqual(['* Double-check the migration.']);
  });

  test('PLAN_QUALITY_GATE_VAGUE_WORDS covers the issue-cited examples', () => {
    expect(PLAN_QUALITY_GATE_VAGUE_WORDS).toContain('monitor');
    expect(PLAN_QUALITY_GATE_VAGUE_WORDS).toContain('be careful');
  });
});

// A sweep-to-zero AC's grep pattern quotes its `\|`-alternation branches in backticks (e.g.
// `` `grep -rn "commit the ADR\|planner\.md:288-291" documentation/` ``) — extractQuotedBranches
// pulls those branches out so the overlap check below can test each against other tasks' text.
describe('extractQuotedBranches', () => {
  test("splits a backtick grep command's quoted alternation on the literal \\|", () => {
    const line = '`grep -rn "commit the ADR\\|planner\\.md:288-291" documentation/`';
    expect(extractQuotedBranches(line)).toEqual(['commit the ADR', 'planner\\.md:288-291']);
  });

  test('a line with no quoted span returns []', () => {
    expect(extractQuotedBranches('no quotes here')).toEqual([]);
  });
});

describe('findSweepRetainConflicts', () => {
  const CONFLICT_FIXTURE = [
    '## Task Breakdown',
    '1. **Sweep stale references** — **AC**: `grep -rn "commit the ADR\\|planner\\.md:288-291" documentation/` returns zero remaining matches.',
    '2. **Update PR checklist** — retain the quoted sentence "commit the ADR inside the issue\'s own PR" verbatim.',
  ].join('\n');

  test('a sweep-to-zero AC overlapping a same-plan retain instruction is flagged', () => {
    expect(findSweepRetainConflicts(CONFLICT_FIXTURE)).toEqual([
      { sweepTask: 'Sweep stale references', retainTask: 'Update PR checklist', token: 'commit the ADR' },
    ]);
  });

  test('a sweep-shaped AC with no retain instruction anywhere returns []', () => {
    const section = [
      '## Task Breakdown',
      '1. **Sweep stale references** — **AC**: `grep -rn "commit the ADR" documentation/` returns zero remaining matches.',
    ].join('\n');
    expect(findSweepRetainConflicts(section)).toEqual([]);
  });

  test('a sweep-shaped AC and an unrelated retain instruction (no token overlap) returns []', () => {
    const section = [
      '## Task Breakdown',
      '1. **Sweep stale references** — **AC**: `grep -rn "commit the ADR" documentation/` returns zero remaining matches.',
      '2. **Update changelog** — retain the quoted sentence "release notes stay untouched" verbatim.',
    ].join('\n');
    expect(findSweepRetainConflicts(section)).toEqual([]);
  });

  test('a single task that both sweeps and mentions retain does not conflict with itself', () => {
    const section = [
      '## Task Breakdown',
      '1. **Sweep stale references** — retain nothing; `grep -rn "commit the ADR" docs/` returns zero matches.',
    ].join('\n');
    expect(findSweepRetainConflicts(section)).toEqual([]);
  });
});

describe('findUnscopedSweepACs', () => {
  test('a sweep-to-zero AC with no scope path and no exemption clause is flagged', () => {
    const section = [
      '## Task Breakdown',
      '1. **Sweep stale references** — **AC**: search returns zero remaining matches.',
    ].join('\n');
    expect(findUnscopedSweepACs(section)).toEqual(['Sweep stale references']);
  });

  test('a sweep-to-zero AC carrying both a backtick path and "no exemptions" is not flagged', () => {
    const section = [
      '## Task Breakdown',
      '1. **Sweep stale references** — **AC**: `grep -rn "foo" bar/` returns zero remaining matches under `documentation/`, no exemptions.',
    ].join('\n');
    expect(findUnscopedSweepACs(section)).toEqual([]);
  });

  test('a sweep-to-zero AC missing either scope path or exemption clause is still flagged', () => {
    const onlyPath = '1. **Path only** — **AC**: zero remaining matches under `documentation/`.\n';
    const onlyExempt = '1. **Exempt only** — **AC**: zero remaining matches, no exemptions.\n';
    expect(findUnscopedSweepACs(onlyPath)).toEqual(['Path only']);
    expect(findUnscopedSweepACs(onlyExempt)).toEqual(['Exempt only']);
  });
});

// Issue #769 — a plan's Task Breakdown bullet that freezes a `facts.ts` `§ facts` value (e.g.
// `VCODE_TABLE_ROW_COUNT`) as a literal-arithmetic pair ("from `89` to `90`") reproduces every
// time a `V-` row is added, since the count keeps moving between plan time and implement time.
// Advisory-only, same ungrounded shape as findSweepRetainConflicts/findUnscopedSweepACs above.
describe('findFactsLiteralBumps', () => {
  test('a bullet naming a SCREAMING_SNAKE_CASE constant plus a frozen "from X to Y" bump is flagged with the constant and both numbers', () => {
    const section = [
      '## Task Breakdown',
      '1. **Bump the row count** — bump `VCODE_TABLE_ROW_COUNT` (currently `89`) in `facts.ts` from `89` to `90`.',
    ].join('\n');
    expect(findFactsLiteralBumps(section)).toEqual([
      { task: 'Bump the row count', constant: 'VCODE_TABLE_ROW_COUNT', from: '89', to: '90' },
    ]);
  });

  test('a bullet naming a live re-derivation instruction is not flagged', () => {
    const section = [
      '## Task Breakdown',
      '1. **Bump the row count** — read the live count via `parseVcodeTableRows`, then declare `count + 1`.',
    ].join('\n');
    expect(findFactsLiteralBumps(section)).toEqual([]);
  });

  test('an unrelated "from X to Y" phrase with no SCREAMING_SNAKE_CASE constant token is not flagged', () => {
    const section = [
      '## Task Breakdown',
      '1. **Renumber tasks** — renumber the remaining tasks from 3 to 5.',
    ].join('\n');
    expect(findFactsLiteralBumps(section)).toEqual([]);
  });

  test('empty section returns []', () => {
    expect(findFactsLiteralBumps('## Task Breakdown\nno tasks here\n')).toEqual([]);
  });
});
