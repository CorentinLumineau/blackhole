---
issue: #704
plan_base_commit: f28dcee5
track: quick
task_type: refactor
threat_screen_passed: null
ui_gate: null
---

# Plan - Issue #704

## Objective

Retire `EXPECTED_CHECK_COUNT` (`scripts/lib/build/facts.ts`) — a derived rollup of
`results.length` that `verify.ts` already computes independently, bumped in ~30 of the 42 commits
touching `facts.ts` since v0.16.0. This is `R-01` of
`documentation/plans/plan-retrospective-v0.21.0-remediation.md`, and lands first in Wave 0
specifically because retiring it dissolves the `facts.ts` hot-file contention every later
check-adding PR in the wave would otherwise hit.

Two consumers come down with it: `warnOnCheckCountMismatch` (`verify.ts`'s WARN-only comparison),
and the second `TOUCH_PATH_SSOT_PAIRS` entry (`scripts/lib/plan-touch-path-ssot-pairs.ts`) whose
entire premise — that a new `scripts/checks/*.check.ts` module needs a paired `facts.ts` bump —
is exactly the coupling this issue dissolves. `VCODE_TABLE_ROW_COUNT` (the sibling `§ facts`
counter, a true two-sided ground-truth check consumed by `V-GROUND-01`) is untouched.

## Touch-Paths

- `scripts/lib/build/facts.ts`
- `scripts/verify.ts`
- `scripts/verify.runner.test.ts`
- `scripts/lib/plan-touch-path-ssot-pairs.ts`
- `scripts/verify.plan-quality-gate.test.ts`
- `scripts/checks/stop-mode.check.ts` — added beyond the router's touch-path hint; the full
  `EXPECTED_CHECK_COUNT` sweep (below) found a historical-rationale comment here the AC's clean
  grep requires removed (V-SCOPE-02 note: declared here rather than left implicit)
- `scripts/verify.stop-mode.test.ts` — same reason as the line above
- `src/references/config-template.md` plus all generated dist trees per
  `scripts/lib/build/targets.ts`

## Documentation Impact

`src/references/config-template.md` (a build source, not a `documentation/` file) is reworded and
rebuilt — its ~9 mirrored dist copies regenerate via `bun run build`, no hand-editing.

No file under `documentation/` is touched. The full-repo sweep also found `EXPECTED_CHECK_COUNT`
cited in `documentation/architecture/retrospective-blackhole.md` (the dated audit report this
whole remediation wave derives from) and in five already-`accepted` ADRs
(`ADR-009`, `ADR-015`, `ADR-018`, `ADR-025`, `ADR-026`), two already-completed past plans
(`documentation/plans/plan-campaign-config-confirmation-gate.md` and this issue's own
`documentation/plans/plan-retrospective-v0.21.0-remediation.md`), and one past review
(`documentation/reviews/release-v0.13.1-to-head-audit.md`). These are dated historical records of
what was true at the time they were written, not live SSOT prose an agent still consults for
current guidance — none is touched here (see `reformulation.assumed` below for the scope
reasoning, and the R-01 `## Touch.` line in the retrospective-remediation plan itself, which lists
only `scripts/*` and `src/references/*.md`, never `documentation/`).

One flagged-but-out-of-scope observation: `documentation/plans/plan-retrospective-v0.21.0-remediation.md`
§ Ground rules item 2 currently reads "Until R-01 lands, bump `EXPECTED_CHECK_COUNT` in `facts.ts`
... for every new row" — that clause goes stale the moment this PR merges. Fixing it is not this
issue's Touch-Paths; leaving it for whoever next revises that plan doc (or a dedicated doc-sync
pass) rather than widening this xs-sized PR.

## Codebase Conventions

- `§ facts` SSOT convention (ADR-007 T3/R1′, `facts.ts:1-8`): every declared constant is meant to
  pair with an *independent* scan that verifies it (`V-GROUND-01`, `V-VOCAB-01` shape) —
  "declared once, checked twice, never generated from the scan." `EXPECTED_CHECK_COUNT` never fit
  this shape: its only "check" was `verify.ts` comparing the declared number against the very
  `results.length` `verify.ts` itself produced — one source computing both sides of its own
  comparison, the ADR-007-rejected pattern re-emerging as an integer (retrospective evidence
  RC-D). Removing it is a straightforward deletion, not an extraction — there is no companion
  scan to preserve.
- `TOUCH_PATH_SSOT_PAIRS` (`scripts/lib/plan-touch-path-ssot-pairs.ts`) is an advisory, non-blocking
  finder (`touch_paths_ssot_gap`, never `failing_checks`, per #575 precedent) — shrinking it from
  two pairs to one changes only which gaps it can *advise* on, never a blocking gate.

## Task Steps

1. **TDD Baseline Verification** — Confirm the pre-change suite is green before touching anything.
   **AC**: `bun test 2>&1 | tail -20` and `bun run verify 2>&1 | tail -5` both exit 0 at
   `plan_base_commit`; pass/fail counts quoted in the completion evidence.

2. **Retire the constant and its WARN comparison**
   (`scripts/lib/build/facts.ts`, `scripts/verify.ts`, `scripts/verify.runner.test.ts`):
   - `facts.ts`: delete the `/** Total check count ... */` JSDoc block and the
     `export const EXPECTED_CHECK_COUNT = 73;` line immediately below it (currently
     `facts.ts:139-153`). Leave `VCODE_TABLE_ROW_COUNT` and every other export untouched.
   - `verify.ts`: remove `import { EXPECTED_CHECK_COUNT } from './lib/build/facts.ts';`; remove
     the exported `warnOnCheckCountMismatch(results, expected)` function entirely; remove its
     call site (`warnOnCheckCountMismatch(results, EXPECTED_CHECK_COUNT);`) inside
     `runVerifyMain`. `runVerifyMain` otherwise keeps its header/results/summary
     logging unchanged.
   - `verify.runner.test.ts`: drop `warnOnCheckCountMismatch` from the `./verify` import list;
     delete the `describe('warnOnCheckCountMismatch', ...)` block wholesale; in the
     `runVerifyMain` "returns 0 and prints header, discovered checks, and summary on happy path"
     test, remove the now-false `expect(warnSpy).toHaveBeenCalled();` assertion and the `warnSpy`
     spy/restore lines that only existed to support it (the other `runVerifyMain`/`main()` tests'
     `warnSpy` spies were already unasserted defensive noise — drop them too so no test spies on
     a call that no longer happens).
   - **AC**: `rg -n 'EXPECTED_CHECK_COUNT|warnOnCheckCountMismatch' scripts/lib/build/facts.ts scripts/verify.ts scripts/verify.runner.test.ts`
     returns zero matches; `bun test scripts/verify.runner.test.ts` green.

3. **Retire the new-check-module Touch-Paths trigger**
   (`scripts/lib/plan-touch-path-ssot-pairs.ts`, `scripts/verify.plan-quality-gate.test.ts`) —
   V-TEST-10 note: this task deliberately removes two test cases and narrows a third assertion;
   the reason is stated inline below and in the module comment, not left implicit, per this
   plan's `execution_mode: standard` stamp (task_type `refactor`, but the pre-existing suite's
   assertions are intentionally retired per this issue's AC, not silently loosened):
   - `plan-touch-path-ssot-pairs.ts`: shrink `TOUCH_PATH_SSOT_PAIRS` to its single remaining
     entry (the `VCODE_TABLE_ROW_COUNT` pair; delete the `EXPECTED_CHECK_COUNT` object literal).
     Delete `newCheckModuleTriggered`, `CHECK_MODULE_PATH`, and `NEW_CHECK_MODULE_TEXT` in full.
     Delete the `if (newCheckModuleTriggered(declared, planBody)) { ... }` block inside
     `findTouchPathSsotGaps`, leaving only the `vcodesRowAddTriggered` branch. Update the
     top-of-file comment ("SSOT pairs (V-code row mint → facts.ts / new check module →
     facts.ts)") to drop the retired half.
   - `verify.plan-quality-gate.test.ts`: delete the `'new check module in Touch-Paths without
     facts.ts is flagged'` and `'new check module with facts.ts declared returns []'` tests
     (they exercise the just-deleted branch). Change `'TOUCH_PATH_SSOT_PAIRS documents exactly
     two relationships'` to assert `toHaveLength(1)` and only
     `TOUCH_PATH_SSOT_PAIRS[0].constant === 'VCODE_TABLE_ROW_COUNT'`, dropping the `[1]`
     assertion. Leave the `'#606 shape...'`, `'companion already declared returns []'`, and
     `'wording-only vcodes edit...'` tests untouched — they exercise only the retained
     `vcodesRowAddTriggered` path and their expectations do not change.
   - **AC**: `rg -n 'EXPECTED_CHECK_COUNT|newCheckModuleTriggered|CHECK_MODULE_PATH|NEW_CHECK_MODULE_TEXT' scripts/lib/plan-touch-path-ssot-pairs.ts scripts/verify.plan-quality-gate.test.ts`
     returns zero matches; `bun test scripts/verify.plan-quality-gate.test.ts` green.

4. **Reword the two historical-comment consumers found by the sweep**
   (`scripts/checks/stop-mode.check.ts`, `scripts/verify.stop-mode.test.ts`) — comment-only,
   no behavior change:
   - `stop-mode.check.ts:71` — reword "// Issue #491 — stop --now leg A: worker-side ask wiring.
     Extends this existing check rather than adding a new one, since scripts/lib/build/facts.ts's
     EXPECTED_CHECK_COUNT is frozen." to drop the frozen-counter clause; keep the substance
     ("extends this existing check rather than adding a new one").
   - `verify.stop-mode.test.ts:63-65` — reword "checkStopModeWiring() is extended (not a new
     check function — EXPECTED_CHECK_COUNT stays 53)" to drop the parenthetical.
   - **AC**: `rg -n EXPECTED_CHECK_COUNT scripts/checks/stop-mode.check.ts scripts/verify.stop-mode.test.ts`
     returns zero matches; `bun test scripts/verify.stop-mode.test.ts` still returns exactly one
     `V-STOP-02` result (unchanged behavior).

5. **Reword the live SSOT prose citation and rebuild**
   (`src/references/config-template.md`):
   - Line 87 (`wave_scheduling.batched_checks_pr` row): reword "Owner-granted exception allowing
     one PR to implement several `scripts/checks/*.check.ts` modules with a single
     `EXPECTED_CHECK_COUNT` bump" to drop the "with a single `EXPECTED_CHECK_COUNT` bump" clause
     — e.g. "...allowing one PR to implement several `scripts/checks/*.check.ts` modules
     together". Leave the key itself and its `.allowed`/`.granted_at`/`.granted_by`/`.rule`/
     `.constraints` sub-rows untouched — whether the whole exception is now vestigial (its
     original rationale was exactly this counter's hot-file contention) is a judgment call
     outside this xs-sized retirement's scope; note it as a follow-up observation, do not act on
     it here.
   - Run `bun run build`; commit the regenerated mirrored copies (source plus its dist trees per
     `scripts/lib/build/targets.ts` — `references/config-template.md`,
     `codex-skills/blackhole/references/config-template.md`,
     `.cursor/skills/blackhole/references/config-template.md`,
     `skills/blackhole/references/config-template.md`,
     `plugins/blackhole/skills/blackhole/references/config-template.md`,
     `plugins/blackhole-claude/skills/blackhole/references/config-template.md`,
     `plugins/blackhole-agent-plugins/skills/blackhole/references/config-template.md`,
     `.claude/skills/blackhole/references/config-template.md`,
     `.agents/build/skills/blackhole/references/config-template.md`).
   - **AC**: `bun run build` exits 0 with `git status --porcelain` showing only the source file
     plus its dist-tree mirrors changed (no other files); `rg -rn EXPECTED_CHECK_COUNT
     src/references/ references/ codex-skills/ .cursor/ skills/ plugins/ .claude/skills/
     .agents/build/skills/` returns zero matches.

6. **Full-sweep verification** — the AC this whole plan exists to satisfy:
   - `grep -rn EXPECTED_CHECK_COUNT scripts src` returns zero matches.
   - `grep -rn EXPECTED_CHECK_COUNT documentation` returns matches only in the pre-existing
     historical files enumerated in `## Documentation Impact` above (none newly introduced, none
     edited) — no live SSOT doc under `documentation/` mentions it.
   - `rg -n 'VCODE_TABLE_ROW_COUNT = ' scripts/lib/build/facts.ts` still shows the pre-existing
     declared value, confirming it was never touched.
   - `rg -n -B2 -A2 EXPECTED_CHECK_COUNT scripts src` returns nothing (vacuously confirms no
     residual `facts.ts` header/`V-GROUND-01` co-mention — the constant's own JSDoc never cited
     `V-GROUND-01`, and no other `V-GROUND-01` prose site cites the constant, so this AC clause
     from the retrospective plan is satisfied by task 2's deletion with nothing further to do).
   - **AC**: `bun run verify 2>&1 | tail -5` exits 0, all discovered checks pass including
     `V-GROUND-01` (its logic in `ground-truth.check.ts` never referenced the retired constant,
     so it is unaffected); `bun test 2>&1 | tail -20` exits 0, full suite green; pass/fail counts
     quoted in the completion evidence alongside the baseline counts from task 1 (should match —
     this issue removes dead code and its dedicated tests, it adds no new failures and fixes
     none).

## Sprint Contract

One PR, `blackhole/issue-704`, closing #704. Scope is exactly the six tasks above — no other
`facts.ts` change, per the campaign note that this issue lands first in the wave specifically to
clear the hot-file contention for everything after it.
