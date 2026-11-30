---
issue: #713
plan_base_commit: 100b8124
track: quick
task_type: null
threat_screen_passed: null
ui_gate: null
---

# Plan - Issue #713

## Objective
Add a build-harness integration test that compiles `src/references/model-routing.md` for the
`skills` platform target and asserts the `{{#skills}}` block resolves correctly alongside the
host-agnostic per-role tier tables, then replace the "Unverified" note at
`model-routing.md:171-173` with a citation to that test — closing R-20 of
`documentation/plans/plan-retrospective-v0.21.0-remediation.md`.

## Touch-Paths
- `scripts/build.test.ts`
- `src/references/model-routing.md`, plus all generated dist trees per
  `scripts/lib/build/targets.ts`

No `scripts/lib/build/*.test.ts` file is touched — see Codebase Conventions below for why the
test lands in `scripts/build.test.ts` instead of a new `scripts/lib/build/content.test.ts`.
`content.ts` itself is not modified: `applyPlatformConditionals` already handles the `skills`
target (`scripts/lib/build/content.ts:85`); this issue is test-only plus the doc-note edit.

## Documentation Impact
`src/references/model-routing.md`'s `{{#skills}}` block prose changes (the "Unverified" sentence
is replaced by a test citation) — this **is** the Touch-Paths file, not a separate companion doc.
No other companion/consumer doc is affected: no `ARCHITECTURE.md`, `DESIGN.md`, or
`documentation/decisions/INDEX.md` entry references this note. `None — the only doc affected is
already listed under Touch-Paths.`

## Task Breakdown
- [ ] **TDD Baseline Verification**: Run `bun test scripts/build.test.ts` to confirm the existing
  `applyPlatformConditionals` / `describe('applyPlatformConditionals', ...)` suite is green before
  adding the new test. — **AC**: baseline run output quoted, 0 failures, in the completion
  evidence.
- [ ] **Write Failing Test**: Add a new `test(...)` inside the existing
  `describe('applyPlatformConditionals', ...)` block in `scripts/build.test.ts` (same describe
  block used by the sibling `skills`-target tests at lines 111 and 117 — do not open a new
  top-level `describe`). The test must:
  1. Read the real `src/references/model-routing.md` from disk (`fs.readFileSync(path.join(root,
     'src/references/model-routing.md'), 'utf-8')`) — an integration test against the actual
     source file, not a synthetic fixture, matching this AC's "compiles model-routing.md" wording.
  2. Call `applyPlatformConditionals(source, 'skills')`.
  3. Assert the compiled output `.toContain('### skills.sh / generic')` and
     `.toContain('No fixed slug list')` (the `{{#skills}}` block resolved).
  4. Assert `.not.toContain('### Cursor')`, `.not.toContain('### Claude Code')`,
     `.not.toContain('### Codex CLI')`, `.not.toContain('### Antigravity / Gemini')` (the other
     four `{{#host}}` blocks were stripped, not just the `skills` one kept).
  5. Assert the host-agnostic **Base tier by role and track** table (§ Task-tier matrix, outside
     any `{{#host}}` wrapper) survives unchanged for every role — assert
     `.toContain('| \`router\` | \`economy\` |')`, `.toContain('| \`planner\` + \`track: design\`
     | \`premium\` |')`, `.toContain('| \`implementer\` | \`standard\` |')`, and
     `.toContain('| \`reviewer\` | \`standard\` |')` — this is the "resolved model ladder per
     role" the AC names: for the `skills` target, per-role tier resolution has no fixed slug
     ladder of its own (§ skills.sh block says "map economy/standard/premium to the installing
     harness's documented tiers"), so the test asserts the role→tier mapping table that feeds
     that resolution is present and correct in the compiled output, rather than asserting a
     fixed slug (there is none to assert for this target).
  — **AC**: test file compiles; running it before the doc edit below (title unchanged) fails only
  if the assertions are wrong — this step is "write it correctly the first time" since there is
  no separate red/green step for a pure-assertion test with no production code path to change.
  Treat "compiles and asserts as listed" as the pass condition; there is no code change under
  test to red/green against.
- [ ] **Replace the Unverified note**: In `src/references/model-routing.md`, replace the sentence
  "**Unverified** until a harness integration test exists; do not assume portable effort tokens."
  (lines ~171-173, inside the `{{#skills}}` block) with a citation to the new test, e.g.:
  "**Verified** by `scripts/build.test.ts`'s `applyPlatformConditionals` `skills`-target
  model-ladder test; do not assume portable effort tokens beyond the generic tier mapping it
  checks." Keep the "do not assume portable effort tokens" caveat — the test verifies tier-table
  resolution, not that any specific harness under `skills.sh` exposes a fixed slug ladder (there
  genuinely isn't one, per the block's own "No fixed slug list" line). — **AC**: `grep -n
  "Unverified" src/references/model-routing.md` returns no match inside the `{{#skills}}` block;
  `grep -n "scripts/build.test.ts" src/references/model-routing.md` returns one match citing the
  new test.
- [ ] **Build regenerated trees**: Run `bun run build` and verify only
  `src/references/model-routing.md`'s mirrored output files change (per-target copies under
  `.claude/`, `.cursor/`, `skills/`, `codex-*`, `.agents/build/` per
  `scripts/lib/build/targets.ts`) — no other generated file diverges. — **AC**: `git status
  --porcelain` after `bun run build` shows only `model-routing.md` source + its generated mirrors
  as modified (roughly 8 files per `plan-retrospective-v0.21.0-remediation.md` § Ground rules
  item 3's estimate), plus the new test in `scripts/build.test.ts` (source, not generated).
- [ ] **Verify Integrity**: Run `bun test scripts/build.test.ts` then `bun run verify`. — **AC**:
  `bun test scripts/build.test.ts` green including the new test; `bun run verify` green with no
  new V-CONTENTGATE-01/02 finding on `scripts/build.test.ts` (not a budgeted file — no
  `CONTENT_GATE_BUDGETS` entry matches `scripts/build.test.ts` or `src/references/*.md`
  generically, so no ceiling check applies to either touched file) and no doc-governance finding
  (Documentation Impact is `None`, no new `documentation/` file created).

## Sprint Contract
Definition of done for every task without a narrower AC above: `bun test scripts/build.test.ts`
and `bun run verify` both green, evidence quoted in the completion report. Narrower ACs (the
`grep` checks on the Unverified-note replacement, the `git status --porcelain` scoped-diff check
on the build step) supersede the blanket phrasing for their own task.

## AC → Task Mapping
| Issue AC | Task | Verification command |
|---|---|---|
| A test compiles `model-routing.md` for the `skills` target and asserts the resolved model ladder per role | Write Failing Test | `bun test scripts/build.test.ts -t "skills"` (or the full suite: `bun test scripts/build.test.ts`) |
| `model-routing.md:171-173` Unverified note removed or replaced by the test citation | Replace the Unverified note | `grep -n "Unverified" src/references/model-routing.md` (expect no match in the `{{#skills}}` block); `grep -n "scripts/build.test.ts" src/references/model-routing.md` (expect one match) |
