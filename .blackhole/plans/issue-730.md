---
issue: #730
plan_base_commit: 0a7ec157
track: quick
task_type: null
threat_screen_passed: null
ui_gate: null
---

# Plan - Issue #730

## Objective

`src/references/phase-review.md` § "Reviewer prompt must include" (line 41) still tells the
orchestrator to include an unconditional bullet — "Full V-code audit checklist from
`{{VCODES_PATH}}`" — in every `reviewer` spawn prompt. That claim went stale when
`review-core.md` gained its own `## Reviewer prompt requirements` section (line 281, confirmed
live), which states the checklist is **dispatch-mode-dependent, not universal**: Full and
Security-mode dispatch get the whole `{{VCODES_PATH}}` checklist, but Recheck mode narrows it to
fix-commits-only (`§§1–10 not re-run against the whole diff`) and Verification mode runs no
checklist at all (`§§1–23 not run`) — see `review-core.md:289-296`. phase-review.md's bullet
predates that table and never got updated to defer to it, so a reader following phase-review.md
alone is told to attach the full checklist even for a Recheck/Verification dispatch, which is
false. The issue's own dependency (#709, closed) is not the blocker; the fix is the citation
itself, per the router rationale.

The fix mirrors a bullet already sitting one line below it in the same list — line 44's Route
check bullet already defers to `review-core.md § Recheck mode` "for the exact trigger
conditions... (not restated here)" instead of restating that mode's mechanics. The V-code
checklist bullet gets the identical treatment: cite `review-core.md § Reviewer prompt
requirements` instead of restating (and now misstating) checklist scope.

**Pareto**: Gain 4 (removes a stale, actively-misleading protocol claim from a file every
`reviewer` spawn is built from — a future editor updating checklist scope would otherwise have
two places to keep in sync, and the wrong one is unconditional), Effort 2 (one bullet edit + one
small structural test). Priority = 4 × (11 − 2) = 36 ≥ 30 — proceeds.

**Rulings ledger**: `documentation/reference/product-principles.md` read in full
(`rulings_revision: 5`). Four `active` rulings on file — R-001 documentation-integration-floor,
R-002 merge-mode-no-default, R-003 decision-gates-carry-an-executive-summary, R-004
campaign-implements-actionman-reviews — none implicated: this issue touches only
`src/references/phase-review.md` (a build source, not `documentation/`), adds no merge-mode
behavior, adds no design/brainstorm decision gate, and touches no ActionMan review flow.
`ruling_conflicts: []`.

## Touch-Paths

- `src/references/phase-review.md` plus all generated dist trees per
  `scripts/lib/build/targets.ts` (compiles into `.cursor/`, `.claude/`, `skills/`, `codex-*`,
  `.agents/build/`, `plugins/` — do not hand-edit those trees; implementer's normal build step
  regenerates them)
- `scripts/verify.phase-review-prompt-citation.test.ts` (new file)

No other file changes. In particular: **do not** edit `src/references/review-core.md` — its
`## Reviewer prompt requirements` table is correct and is the citation target, not the bug.

## Documentation Impact

None — internal build-source rules/reference file citation fix (`src/references/phase-review.md`
is not itself under `documentation/`). No `documentation/` consumer doc, public API, schema, or
config surface is affected — matches the router's `docs_impact: false` determination.

## Codebase Conventions

| Touchpoint | Existing pattern | Citation |
|---|---|---|
| Cross-file "defer instead of restate" bullet style | phase-review.md's own Route-check bullet already defers to `review-core.md § Recheck mode ... (not restated here)` rather than re-explaining recheck mechanics inline | `src/references/phase-review.md:44` |
| `{{VCODES_PATH}}` template placeholder | Resolved at build time by `content.ts`'s `replaceAll('{{VCODES_PATH}}', rulesPath)` — both phase-review.md and review-core.md already use the literal `{{VCODES_PATH}}` token, so the replacement bullet keeps using it unchanged rather than inlining a path | `scripts/lib/build/content.ts:121` |
| Dispatch-mode-dependent checklist table (the citation target) | `review-core.md`'s `## Reviewer prompt requirements` section states the per-mode table is "their citation target, not a restatement each mode must independently reconcile against" — this plan's fix is exactly that citation, for the one remaining restatement site | `src/references/review-core.md:281-296` |
| Cross-file citation-guard test pattern (structural test that checks both the citing file's citation text AND that the cited target still exists/still matches) | `scripts/verify.model-routing-effort.test.ts`'s `'documents skills.sh/generic effort policy as inherit, backed by a live build.test.ts citation (issue #746)'` test — checks the citing prose names its target, then independently re-reads the target file to confirm the citation still resolves | `scripts/verify.model-routing-effort.test.ts:62-79` (landed via PR #751 / issue #746) |
| `verify.*.test.ts` naming convention for structural/prose-locking tests on `src/references/*.md` | Existing sibling files `scripts/verify.model-routing-effort.test.ts`, `scripts/verify.doc-health.test.ts`, `scripts/verify.adr-status.test.ts` | `scripts/` (directory listing) |
| Comment discipline (V-DOC-06) | No issue/PR numbers inside phase-review.md's prose itself (this is a doc citation fix, not a source-code comment) — the new test file's `test(...)` description string is the one place an issue number may appear, per this repo's convention that a regression test may carry its issue number in the function/test name only, never in an inline comment body | `mercure-plugin/rules/references/comment-discipline.md` (global rule); precedent: `scripts/verify.model-routing-effort.test.ts:65` names `(issue #746)` in the test description, never in a `//` comment |

## Task Breakdown

- [ ] **TDD Baseline Verification (confirm current behavior)**: Run
      `bun test scripts/verify.model-routing-effort.test.ts scripts/verify.doc-health.test.ts`
      (a narrow, already-passing scope — establishes the harness runs clean before this issue's
      new file is added; do not run the full suite yet). — **AC**: exit code 0, pass/fail counts
      quoted in the completion evidence.

- [ ] **Write Failing Test**: Create `scripts/verify.phase-review-prompt-citation.test.ts`:

      ```ts
      import { describe, expect, test } from 'bun:test';
      import * as fs from 'fs';
      import * as path from 'path';

      // Structural test locking issue #730: phase-review.md's "Reviewer prompt must include"
      // section must cite review-core.md's dispatch-mode-dependent table instead of restating
      // the V-code checklist as an unconditional "Full V-code audit checklist" bullet.

      const root = path.resolve(import.meta.dirname, '..');
      const phaseReviewPath = path.join(root, 'src/references/phase-review.md');
      const reviewCorePath = path.join(root, 'src/references/review-core.md');

      const readPhaseReview = () => fs.readFileSync(phaseReviewPath, 'utf-8');
      const readReviewCore = () => fs.readFileSync(reviewCorePath, 'utf-8');

      describe('phase-review.md — Reviewer prompt must include (issue #730)', () => {
        test('cites review-core.md § Reviewer prompt requirements instead of restating an unconditional full-checklist claim', () => {
          const content = readPhaseReview();
          const section = content.match(/## Reviewer prompt must include\n([\s\S]*?)\n##/)?.[1] ?? '';
          expect(section).toMatch(/review-core\.md/);
          expect(section).toMatch(/Reviewer prompt requirements/);
          // The stale bullet claimed the full checklist unconditionally; that exact claim must be gone.
          expect(section).not.toMatch(/^- Full V-code audit checklist from `\{\{VCODES_PATH\}\}`\s*$/m);
        });

        test('the cited review-core.md section still exists and still carries the per-dispatch-mode table (cross-file coherence guard)', () => {
          const reviewCoreContent = readReviewCore();
          expect(reviewCoreContent).toMatch(/## Reviewer prompt requirements/);
          const section = reviewCoreContent.match(/## Reviewer prompt requirements\n([\s\S]*?)\n##/)?.[1] ?? '';
          expect(section).toMatch(/dispatch mode/i);
          expect(section).toMatch(/Full V-code checklist/);
          expect(section).toMatch(/Recheck/);
          expect(section).toMatch(/Verification/);
        });
      });
      ```

      — **AC**: file exists at that path with both `test(...)` blocks named above; running
      `bun test scripts/verify.phase-review-prompt-citation.test.ts` fails RED — specifically the
      first test fails on `expect(section).not.toMatch(...)` because the stale bullet is still
      present — with `1 pass, 1 fail` (the second test passes unchanged, since review-core.md is
      not touched by this issue).

- [ ] **Implement Minimal Logic**: In `src/references/phase-review.md`, replace line 41's bullet

      ```
      - Full V-code audit checklist from `{{VCODES_PATH}}`
      ```

      with

      ```
      - V-code checklist scope is dispatch-mode-dependent, not universal — see `review-core.md` § Reviewer prompt requirements for the per-mode table (not restated here)
      ```

      No other line in the file changes (lines 1-40 and 42-79 stay byte-identical). —
      **AC**: `bun test scripts/verify.phase-review-prompt-citation.test.ts` reports `2 pass, 0
      fail`; `git diff --stat` for this task shows only
      `src/references/phase-review.md` and `scripts/verify.phase-review-prompt-citation.test.ts`
      touched (plus any build-generated dist-tree files from the implementer's rebuild step,
      per Touch-Paths above).

- [ ] **Verify Integrity**: Run
      `bun test scripts/verify.phase-review-prompt-citation.test.ts scripts/verify.model-routing-effort.test.ts scripts/verify.doc-health.test.ts`
      (scoped re-run, resource-frugal — do not run the unscoped full suite for this
      single-bullet doc fix) plus the project's build step so generated dist trees stay in sync
      with the edited source (`bun run build`, per `scripts/lib/build/targets.ts`'s compile
      contract). — **AC**: test command exits 0 with all tests passing (quote the final
      pass/fail line); build command exits 0 with no diff left in the generated dist trees
      after running it (confirm via `git status --porcelain` scoped to the dist directories from
      Touch-Paths).

## Sprint Contract

Done when:
1. `scripts/verify.phase-review-prompt-citation.test.ts` exists with both named assertions and
   passes.
2. `src/references/phase-review.md` line 41's bullet cites `review-core.md § Reviewer prompt
   requirements` instead of restating an unconditional "Full V-code audit checklist" claim; no
   other prose line in the file changed.
3. Generated dist trees are rebuilt and match the edited source (`bun run build` exit 0, clean
   `git status` on those trees).
4. PR body contains `Closes #730` (`V-GIT-01`).
