---
issue: #575
plan_base_commit: c26fa70
track: quick
task_type: bugfix
threat_screen_passed: null
ui_gate: null
rulings_checked_at: 4
ruling_conflicts: []
---

# Plan — Issue #575

Plan quality gate checks that ACs exist, not that they are mutually satisfiable — a
contradictory plan passes all 5 checks.

## Correction to upstream evidence — read before the rest of this plan

The investigator's evidence note (`plans/issue-575-analysis.md`, plus its own "Orchestrator
correction" appendix) frames the live instance as a **numeric/directional count contradiction**
("count must stay 2" vs. an operation that changes the count) and recommends that sub-class —
"directional pairs" — as the highest-yield starting scope. Both the note and its correction
attribute that specific numeric-count shape to issue **#569** (`F-00177`), and treat the **#481**
provenance in `queue.json`'s notes field as an unverified claim with no supporting ledger row.

Having now read `gh issue view 575` directly (the note apparently did not), the real #481
instance quoted in the issue body is a **different, third pattern**, not the numeric/directional
one the note and its correction discuss:

> a **sweep/grep AC asserting zero matches** (`grep -rn "commit the ADR\|planner\.md:288-291"
> documentation/` → **AC**: zero remaining matches) whose pattern textually overlaps a **retain
> instruction** elsewhere in the same plan (`retain the quoted sentence "commit the ADR inside
> the issue's own PR"`) — one alternative of the sweep pattern (`commit the ADR`) is a substring
> of the text the other task is instructed to keep.

This is documented with full detail (task text, quoted strings, both conflicting instructions)
directly in the issue body — it is not a bare queue-note claim, regardless of whether a matching
`F-*` ledger row exists. The issue's own **Acceptance criteria** section already commits to this
exact sub-class ("Start with the tractable, high-yield case: a sweep/grep AC asserting zero
matches whose pattern overlaps text another task is instructed to retain") — it does not ask for
directional-pair or numeric-contradiction detection at all.

**Net effect on this plan**: I am targeting the issue's own stated sub-class (sweep-to-zero vs.
retain-instruction pattern overlap), not the investigator note's "directional pairs"
recommendation. The note's feasibility analysis (undecidability of the general case, advisory
non-blocking precedent, existing gate's structural-not-semantic nature) still holds and is used
below — only the choice of *which* sub-class to build is corrected against the issue's own primary
source. This does not reduce the confirmed-sample-size caution the note raises (still **one**
fully-documented instance, #481, now with much stronger evidence than the note credited it —
plus the #569 numeric-count instance as a second, *different*-shaped data point) — see Design
Decision § 3 below.

## Objective

Add two **advisory-only** (never blocking) checks to the planner's existing Standard-track plan
quality gate (`src/agents/planner.md` Step 8): (1) detect a `## Task Breakdown` sweep-to-zero AC
whose grep/search pattern textually overlaps a same-plan "retain" instruction, reporting the two
conflicting task labels and the overlapping token; (2) detect a sweep-to-zero AC that fails to
state its scope (a path) or an exemption clause. Both ship together per the issue's AC #4
("the complementary half is cheaper and should ship with it").

## Design Decision

**1. Sub-class targeted**: sweep-to-zero-AC-vs-retain-instruction pattern overlap — the issue's
own explicit, already-specified AC #1, not the investigator note's "directional pairs"
recommendation (see correction above). This is a narrower, more mechanical pattern than either of
the note's two feasible sub-classes: it is pure substring/token overlap between two already-quoted
strings in the plan text, not a semantic count comparison — arguably *more* tractable than either
of the note's ~70%/~90% estimates, because both sides of the comparison are already delimited by
quotation marks in well-formed plan prose (no free-text parsing of what a number "means").

**2. False-positive tolerance**: high tolerance, by design — the check is advisory only (see
`## Quality Gate Results` row semantics below: `PASS` or `ADVISORY: <finding>`, never `FAIL`). It
never sets `status: blocked` and never populates the planner's JSON `failing_checks` array. When
unsure, the check flags rather than stays silent — the cost of a false positive is a planner
glance at a one-line advisory row citing the two task labels and the overlapping token; the cost
of a false negative is the exact failure mode #575 documents. This mirrors the existing
`V-DOC-GOV-01/02/03` precedent in `blackhole-vcodes.md` (WARN-tier, "no reviewer audit site
exists for this code... enforced solely by the writing agent remembering to check") — no new
V-code is minted for this issue; see § 4 below.

**3. Cost vs. a human catching it at review**: proceeding. Confirmed sample size is genuinely one
instance of *this* pattern (#481) — the note's caution about not overbuilding on n=1 is heeded and
is exactly why this stays advisory-only rather than blocking, and why no new V-code/reviewer audit
site is added. What tips this to "build it" rather than "skip it": the human catch in #481 was
described as "cost was bounded only because the worker flagged it rather than complying" — i.e.
the plan's own gate did not catch it, a downstream worker's judgment call did, under the exact
time-pressure conditions the issue argues are the worst place for this to surface. An advisory
plan-time flag is strictly cheaper than relying on that worker judgment call recurring, and the
implementation cost here is deliberately kept minimal (§ 4 below: no new file, no new blocking
`CheckResult`, no `EXPECTED_CHECK_COUNT` bump) — Pareto math: Gain 5 (matches the issue's own
estimate — prevents a compliant-looking but unexecutable plan reaching a worker) × (11 − Effort 3)
= **Priority 40** ≥ 30 gate. Proceeds.

**4. Implementation shape — avoids the `scripts/lib/build/facts.ts` lock (issue #482)**: the
existing three grounding checks in `scripts/checks/plan-quality-gate.check.ts`
(`checkPlanQualityGateGrounding` / V-PLANGATE-01, `checkExecutionStrategyHeadingGrounding` /
V-PLANGATE-02, `checkStandardTrackBugfixGrounding` / V-PLANGATE-03) are the only entries in that
file's `runChecks()` array, and `scripts/lib/build/facts.ts`'s `EXPECTED_CHECK_COUNT` must be
bumped whenever a domain file's `runChecks()` array gains or loses an entry. This plan adds **no**
new `CheckResult` and **no** new `runChecks()` entry — it appends two marker strings
(`ac_sweep_conflict`, `ac_sweep_scope`) to the *existing* `PLAN_QUALITY_GATE_REQUIRED_MARKERS`
array, which `checkPlanQualityGateGrounding()` (already counted) already verifies against
`planner.md` and `worker-schemas.md`. `scripts/lib/build/facts.ts` is therefore not a Touch-Path
of this plan and there is no collision with #482's lock on that file — confirmed to the
orchestrator: **no serialization needed against #482**.

Precedent for the two new pure detection functions living in this file without their own
`CheckResult`: the file's existing `findMissingCriticalFiles` / `findVagueMitigations` are also
plain exported functions consumed only by `planner.md`'s prose (the planner agent performs the
actual check itself at plan time, using `Glob`/`Read` tools this static-analysis file does not
hold) — not wired into `runChecks()` either. This plan's two new functions follow the identical
shape (V-INT-01: reuse the established pattern, no new shape).

## Touch-Paths

- `scripts/checks/plan-quality-gate.check.ts` (source)
- `scripts/verify.plan-quality-gate.test.ts` (test)
- `src/agents/planner.md` (source)
- `src/references/worker-schemas.md` (source)
- `src/references/plan-template.md` (source)
- plus all generated dist trees per `scripts/lib/build/targets.ts`

**Explicitly NOT touched**: `scripts/lib/build/facts.ts` (see Design Decision § 4 —
`EXPECTED_CHECK_COUNT` stays at its current value); `.claude/rules/blackhole-vcodes.md` /
`src/references/blackhole-vcodes.md` (see § Documentation Impact below — no new V-code).

## API / Schema Baseline

No public API, database schema, or JSON wire-contract change. The planner's return JSON schema
(`worker-schemas.md` § Planner) is unchanged in shape — `failing_checks` stays `string[]`,
populated only `when blocked`. `ac_sweep_conflict` / `ac_sweep_scope` are advisory findings that
surface **only** as `## Quality Gate Results` markdown table row values (`PASS` |
`ADVISORY: <finding>`) inside the generated plan file — they never appear inside the planner's
JSON return, by design (Design Decision § 2). `EXPECTED_CHECK_COUNT` in
`scripts/lib/build/facts.ts` is unchanged (Design Decision § 4).

## Documentation Impact (`docs_governance.enabled: true`)

None — every Touch-Path is agent-prompt source (`src/agents/`, `src/references/`) or campaign
tooling source/test (`scripts/`), not a file under `documentation/`. No new V-code is added to
`src/references/blackhole-vcodes.md` (Design Decision § 2: this follows the existing
`V-DOC-GOV-01` WARN-tier "no reviewer audit site" precedent rather than minting a new code), so
that file is not a Touch-Path either. Rulings ledger checked (`rulings_checked_at: 4`): no
conflict with R-001 (documentation floor — not applicable, no `documentation/` content),
R-002 (`merge_mode` default — not applicable), or R-003 (`AskQuestion` gate content — not
applicable, this plan adds no new gate).

## Task Steps

1. **TDD baseline** — through `with-test-lock`: run `bun test scripts/verify.plan-quality-gate.test.ts`
   and `bun run verify` in this worktree before any edit, and record the pass/fail and check
   counts. — **AC**: both commands' output is captured and quoted verbatim in the completion
   evidence (no fixed number is asserted here — the live count is whatever this worktree reports
   today).

2. **Write failing tests** in `scripts/verify.plan-quality-gate.test.ts` for four not-yet-existing
   exports from `scripts/checks/plan-quality-gate.check.ts`: `extractQuotedBranches`,
   `splitTaskBreakdownBullets`, `findSweepRetainConflicts`, `findUnscopedSweepACs`. Required
   fixtures:
   - `extractQuotedBranches`: given a line containing
     `` `grep -rn "commit the ADR\|planner\.md:288-291" documentation/` `` (double-quoted span,
     split on the literal `\|`), returns `['commit the ADR', 'planner\\.md:288-291']`.
   - `findSweepRetainConflicts`: given a two-task `## Task Breakdown` fixture reproducing the live
     #481 shape — one task's AC reads `` zero remaining matches `` and quotes
     `` `grep -rn "commit the ADR\|planner\.md:288-291" documentation/` ``, the other task's text
     reads `retain the quoted sentence "commit the ADR inside the issue's own PR"` — returns
     exactly one conflict object citing both task labels and the overlapping token
     `'commit the ADR'`.
   - `findSweepRetainConflicts`: a fixture with a sweep-shaped AC and no retain instruction
     anywhere in the section returns `[]`.
   - `findSweepRetainConflicts`: a fixture with a sweep-shaped AC and an unrelated retain
     instruction (no token overlap) returns `[]`.
   - `findUnscopedSweepACs`: a sweep-shaped AC with no backtick-quoted path and no exemption
     keyword (`except` / `excluding` / `exempt` / `no exemptions`) is flagged.
   - `findUnscopedSweepACs`: a sweep-shaped AC carrying both a backtick path (e.g.
     `` `documentation/` ``) and the phrase `no exemptions` is not flagged.
   — **AC**: `bun test scripts/verify.plan-quality-gate.test.ts` fails only on these newly-added
   tests (module-resolution/undefined-export failures), and every pre-existing test in the file
   still passes.

3. **Implement the four exports** in `scripts/checks/plan-quality-gate.check.ts` to satisfy task
   2's tests. Restricted to plain, file-local pure functions reusing the file's existing
   `extractBacktickPaths` for scope-path detection (V-INT-02 — no reimplementation of backtick-path
   extraction). No new `CheckResult`, no new entry added to `runChecks()`. — **AC**: `bun test
   scripts/verify.plan-quality-gate.test.ts` passes in full (0 failures); `runChecks()` still
   returns exactly 3 `CheckResult`s with ids `['V-PLANGATE-01', 'V-PLANGATE-02', 'V-PLANGATE-03']`,
   unchanged from the task-1 baseline.

4. **Extend marker grounding**: append `'ac_sweep_conflict'` and `'ac_sweep_scope'` to the
   exported `PLAN_QUALITY_GATE_REQUIRED_MARKERS` array; update the `FIXED` / `STALE` fixtures in
   the existing `describe('PLAN_QUALITY_GATE_REQUIRED_MARKERS grounding', ...)` block (same file)
   so `FIXED` carries prose for all four markers and `STALE` continues to carry none of them. —
   **AC**: `PLAN_QUALITY_GATE_REQUIRED_MARKERS.length === 4`; the updated `FIXED`/`STALE` tests in
   that describe block pass; `checkPlanQualityGateGrounding()` run against the real `src/` files
   (task 5/6 must land first) returns `ok: true`.

5. **Document in `src/agents/planner.md`**: extend Step 8 (`## Workflow & Planning Steps`, item 8)
   with a bullet for `ac_sweep_conflict` (Standard track, `## Task Breakdown` section-presence
   gated — same convention as the existing Critical-file/Mitigation-concreteness bullets: detects
   a sweep-to-zero AC whose pattern overlaps a same-plan retain instruction; reports the two task
   labels and the overlapping token) and one for `ac_sweep_scope` (detects a sweep-to-zero AC
   missing a stated scope path or exemption clause). State explicitly that both are **advisory
   only**: they populate a new `ADVISORY: <finding>` value in the `## Quality Gate Results` table
   (alongside the existing `PASS`/`FAIL` vocabulary) but never enter `failing_checks` and never
   flip `status` to `blocked`. Add one sentence to Step 7 (`Generate Plan Sections`) instructing
   the planner, when it authors a sweep/grep-to-zero AC itself, to state the scope path and an
   exemption clause (even "no exemptions") inline. — **AC**: `grep -c 'ac_sweep_conflict'
   src/agents/planner.md` ≥ 1; `grep -c 'ac_sweep_scope' src/agents/planner.md` ≥ 1; `grep -c
   'ADVISORY' src/agents/planner.md` ≥ 1.

6. **Document in `src/references/worker-schemas.md`** § Plan quality gate checks: add a short
   paragraph after the existing `ac_mapping` bullet naming `ac_sweep_conflict` / `ac_sweep_scope`
   and stating they are advisory-only and never appear in the `failing_checks` array. — **AC**:
   `grep -c 'ac_sweep_conflict' src/references/worker-schemas.md` ≥ 1; `grep -c 'ac_sweep_scope'
   src/references/worker-schemas.md` ≥ 1.

7. **Extend `src/references/plan-template.md`**'s `## [Standard Only] Quality Gate Results` table
   with two rows immediately after the existing `mitigation_concrete` row: `` | `ac_sweep_conflict`
   | PASS \| ADVISORY | `` and `` | `ac_sweep_scope` | PASS \| ADVISORY | ``. — **AC**: the five
   pre-existing rows (`touch_paths_declared` through `mitigation_concrete`) are byte-identical to
   their pre-change text; the two new rows appear directly below them in that order.

8. **Rebuild dist trees**: `bun run build`. — **AC**: `git status` shows only the five source
   Touch-Paths from task 2-7 plus the generated mirrors `scripts/lib/build/targets.ts` lists for
   the three edited `src/` files changed; `scripts/lib/build/facts.ts` does not appear in `git
   status`.

9. **Verify no regression** — through `with-test-lock`: run `bun run verify` and `bun test`. —
   **AC**: `bun run verify`'s reported check count equals the task-1 baseline exactly (confirms
   `EXPECTED_CHECK_COUNT` untouched); `bun test`'s failure count equals the task-1 baseline's
   failure count (0 new failures), and the new tests from tasks 2 and 4 are present and passing in
   the run output.

## Self Quality-Gate Check (Quick track — advisory, per `phase-plan.md` § Plan approval gate)

| Check | Result |
|---|---|
| `touch_paths_declared` | PASS — explicit list above |
| `schema_baseline` | PASS — no schema/API change (§ API / Schema Baseline) |
| `ac_mapping` | PASS — every Task Step above carries a machine-verifiable `— **AC**:` |
| `critical_files_exist` | N/A — Quick track carries no `## Critical Files` section |
| `mitigation_concrete` | N/A — Quick track carries no `## Execution Strategy & Stop Conditions` section |
