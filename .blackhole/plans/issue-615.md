---
issue: #615
plan_base_commit: 4446419
track: quick
task_type: bugfix
threat_screen_passed: true
ui_gate: null
rulings_checked_at: 4
ruling_conflicts: []
---

# Plan — Issue #615

Plan quality gate checks Touch-Paths are **declared**, not **complete** — a mechanically-forced
companion file (e.g. `facts.ts` when minting V-code rows) can be omitted and surface as
`V-SCOPE-02` against a blameless implementer.

## Objective

Add an **advisory-only** Touch-Paths completeness heuristic to the planner's Step 8 quality
gate: a narrow, fixture-testable SSOT-pair map that flags when a plan declares editing one side of
a documented trigger→companion relationship without declaring the companion path. Follows the #575
precedent (`ac_sweep_conflict` / `ac_sweep_scope`): pure finder in
`plan-quality-gate.check.ts`, planner prose in `planner.md`, never a `failing_checks` entry, never
a new `runChecks()` / `CheckResult` (no `EXPECTED_CHECK_COUNT` bump).

The #606 worked test (issue AC2): a plan whose `## Touch-Paths` lists only
`` `src/references/blackhole-vcodes.md` `` and `` `src/agents/reviewer.md` `` with task text
indicating V-code row mint must advisory-flag the missing `` `scripts/lib/build/facts.ts` `` companion.

**Out of scope (explicit deferral):** constant-level completeness inside an already-declared
`facts.ts` (#611 inverse blind spot — file listed, wrong constant purpose). A diff-vs-plan detector
cannot catch that; defer to a follow-up if needed.

## Design Decision

**1. Remedy shape — direction 2 from analysis, not all three issue directions**

- **Ship:** mechanical SSOT-pair map + `findTouchPathSsotGaps()` (advisory).
- **Supplement:** one Step 8 bullet telling the planner to run the finder (direction 1 lite — prose
  alone failed in #606 when the planner reasoned about `EXPECTED_CHECK_COUNT` and missed
  `VCODE_TABLE_ROW_COUNT`).
- **Do not ship:** direction 3 (accept + rely on implementer self-declaration) — worked once by
  luck, not enforcement; produced hot-file contention (`facts.ts` locked to #482).

**2. Advisory-only (issue AC3)** — high false-positive tolerance by design. When unsure whether
row-add language is present, prefer flagging over silence. Legitimate single-side edits are
guarded (see Task 2 false-positive fixtures). Never sets `status: blocked`.

**3. File-budget pressure** — `scripts/checks/plan-quality-gate.check.ts` is at the
`CONTENT_GATE_BUDGETS['scripts/checks/*.check.ts'].maxFileLoc` ceiling (219 LOC vs 218 budget per
analysis). If the pair map pushes the check file over budget after implementation, extract
`TOUCH_PATH_SSOT_PAIRS` + `findTouchPathSsotGaps` to
`scripts/lib/plan-touch-path-ssot-pairs.ts` and re-export from the check module — same pure-function
contract, keeps the domain check file under the glob-class cap.

**4. No new V-code** — follows #575's `V-DOC-GOV-01` WARN-tier precedent; enforcement is
plan-time advisory + existing `V-GROUND-01` at verify-time.

**Pareto:** Gain 5 × (11 − Effort 3) = **Priority 40** ≥ 30 — proceed.

## Touch-Paths

- `scripts/checks/plan-quality-gate.check.ts` (source)
- `scripts/lib/plan-touch-path-ssot-pairs.ts` (source — create only if Task 2 extraction is required)
- `scripts/verify.plan-quality-gate.test.ts` (test)
- `src/agents/planner.md` (source)
- `src/references/worker-schemas.md` (source)
- `src/references/plan-template.md` (source)
- plus all generated dist trees per `scripts/lib/build/targets.ts`

**Explicitly NOT touched:** `scripts/lib/build/facts.ts` (no new `runChecks()` entry);
`src/references/blackhole-vcodes.md` (no new V-code row).

## Documentation Impact (`docs_governance.enabled: true`)

None — every Touch-Path is agent-prompt source (`src/agents/`, `src/references/`) or campaign
tooling (`scripts/`), not `documentation/` content. Rulings ledger checked (`rulings_checked_at: 4`):
no conflict with R-001, R-002, or R-003.

## Task Steps

1. **TDD baseline** — run `bun test scripts/verify.plan-quality-gate.test.ts` and `bun run verify`
   before any edit; capture output verbatim. — **AC**: both commands pass; output quoted in
   completion evidence.

2. **Write failing tests** for `findTouchPathSsotGaps` (and `TOUCH_PATH_SSOT_PAIRS` export if
   split to lib). Required fixtures in `scripts/verify.plan-quality-gate.test.ts`:
   - **#606 shape (issue AC2):** `## Touch-Paths` lists only `` `src/references/blackhole-vcodes.md` ``
     and `` `src/agents/reviewer.md` ``; task/breakdown text includes row-mint language (e.g.
     "Mint two new V-code rows") → returns at least one gap naming missing
     `` `scripts/lib/build/facts.ts` `` with reason citing `VCODE_TABLE_ROW_COUNT` /
     `V-GROUND-01`.
   - **Companion already declared:** same trigger text but `## Touch-Paths` also lists
     `` `scripts/lib/build/facts.ts` `` → returns `[]`.
   - **Wording-only edit (false-positive guard):** `blackhole-vcodes.md` in Touch-Paths, task text
     changes severity/wording only (no `mint`, `new row`, `insert`, or `V-…row` language) →
     returns `[]`.
   - **New check module pair:** Touch-Paths lists a new `` `scripts/checks/foo.check.ts` `` (or task
     text indicates adding a new check module) without `` `scripts/lib/build/facts.ts` `` → flags
     missing `facts.ts` for `EXPECTED_CHECK_COUNT`.
   - **New check module, facts.ts declared:** both paths listed → returns `[]`.
   — **AC**: `bun test scripts/verify.plan-quality-gate.test.ts` fails only on the new tests;
   pre-existing tests still pass.

3. **Implement `findTouchPathSsotGaps`** — seed `TOUCH_PATH_SSOT_PAIRS` with exactly these two
   relationships (no optional agent-roster pair in this issue):
   | Trigger | Forces | Guard citation |
   |---|---|---|
   | `` `src/references/blackhole-vcodes.md` `` when plan body matches row-add language (`mint`, `new row`, `insert`, `V-…row`) | `` `scripts/lib/build/facts.ts` `` (`VCODE_TABLE_ROW_COUNT`) | `V-GROUND-01` / `ground-truth.check.ts:85-88` |
   | New `` `scripts/checks/*.check.ts` `` path in Touch-Paths or task text indicating new check module | `` `scripts/lib/build/facts.ts` `` (`EXPECTED_CHECK_COUNT`) | `verify.ts:34-37` / `facts.ts:139-145` |
   Reuse `extractBacktickPaths` for reading declared paths (`V-INT-02`). Accept
   `touchPathsSection` + full `planBody` (Task Steps on Quick Track, `## Task Breakdown` on
   Standard). Extract to `scripts/lib/plan-touch-path-ssot-pairs.ts` if check file exceeds budget
   (Design Decision §3). — **AC**: all Task 2 fixtures pass.

4. **Wire planner Step 8** — in `src/agents/planner.md`, append one advisory bullet after the
   #575 `ac_sweep_*` bullets:
   - `touch_paths_ssot_gap` (advisory): run `findTouchPathSsotGaps` on `## Touch-Paths` + task
     text; never `failing_checks`.
   - **Standard Track:** add `touch_paths_ssot_gap` row to `## Quality Gate Results` in
     `plan-template.md` (`PASS` | `ADVISORY: <finding>`).
   - **Quick Track (#606 class):** when findings are non-empty, emit optional
     `## Touch-Paths Completeness Advisory` section (one bullet per gap) so the omission is
     visible before implement — does not block `status: ready`.
   Append `touch_paths_ssot_gap` to `PLAN_QUALITY_GATE_REQUIRED_MARKERS` and add one line under
   `worker-schemas.md` § Plan quality gate checks (advisory-only, same shape as
   `ac_sweep_conflict`). — **AC**: `checkPlanQualityGateGrounding()` still passes;
   `bun test scripts/verify.plan-quality-gate.test.ts` includes a fixture proving
   `touch_paths_ssot_gap` is in `PLAN_QUALITY_GATE_REQUIRED_MARKERS`.

5. **Verify** — `bun run build`, `bun test scripts/verify.plan-quality-gate.test.ts`, `bun run verify`.
   — **AC**: all green; `plan-quality-gate.check.ts` file LOC ≤ 218 OR extraction file exists and
   check file is under budget; completion evidence quotes verify check count unchanged from baseline.
