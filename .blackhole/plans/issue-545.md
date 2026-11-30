---
issue: #545
plan_base_commit: 63d170f
track: standard
task_type: refactor
threat_screen_passed: null
ui_gate: null
---

# Plan - Issue #545

## Objective

`CONTENT_GATE_BUDGETS` (`scripts/lib/build/facts.ts`) is a hard, binary gate: a file/section
passes right up to its ceiling and fails one line past it. Three files have now landed exactly
at their ceiling in this campaign, each time forcing an unplanned, same-PR extraction on whoever
happened to file the next change. This plan adds a **second, advisory check** —
`V-CONTENTGATE-02` — that WARNs (never blocks) once a budgeted file/section crosses **85% of its
ceiling**, so exhaustion is visible several PRs before it blocks instead of at the exact moment
it does. It does not raise, lower, or otherwise touch any existing `maxFileLoc`/`maxSectionLoc`
value (AC #3) — the hard gate (`V-CONTENTGATE-01`) is byte-for-byte behavior-preserving.

## Claims Verified

Every number below was measured directly against the live repo at `plan_base_commit` (`63d170f`),
not taken from the issue body. Two of the issue's own three claims turned out to be stale — see
rows 3 and 6.

| # | Claim | Method | Result |
|---|---|---|---|
| 1 | `CONTENT_GATE_BUDGETS` map and its historical decision-comment | `Read scripts/lib/build/facts.ts:73-111` | Confirmed: 6 keys, `worker-schemas.md` row already bumped `918→950` (facts.ts:107) |
| 2 | `worker-schemas.md` headroom | `wc -l src/references/worker-schemas.md` → 937; budget 950 (facts.ts:107) | **937/950 — 13 lines (1.4%) headroom.** Not 918/918 anymore (#492 already raised the ceiling once; this plan does not raise it again) |
| 3 | `playbook.check.ts` headroom (issue says "218/218") | `wc -l scripts/checks/playbook.check.ts` → 208; glob-class budget 218 (facts.ts:109) | **208/218 — 10 lines (4.6%) headroom.** The #542 extraction genuinely freed room — issue's "218/218" is stale |
| 4 | `planner.md` § Plan Complexity Tracks & Sections headroom (issue says "350/350, live now") | `awk '/^## /{print NR": "$0}' src/agents/planner.md` → headings at lines 12, 16, **67**, 417, 425, 438, 444; section span = 417−67 = 350 lines; budget 350 (facts.ts:106) | **350/350 — 0 lines (0%) headroom, confirmed still exact.** PR #538 landed it *at* the ceiling, not with room to spare — the issue's premise that this file was "resolved" by landing is not correct; it is the single tightest file in the repo today |
| 5 | Live gate currently passes (sanity check on rows 2-4) | Ran `runChecks()` from `scripts/checks/content-gates.check.ts` directly (`with-test-lock bun -e ...`); cross-checked against `gh run list --branch main` → latest "Verify" run `31476563497` at `headSha=63d170f` (this exact HEAD), `conclusion: success` | `[{"id":"V-CONTENTGATE-01","ok":true}]` — confirms row 4's 350/350 is *at*, not *over*, budget (an earlier manual pass mis-measured 358 by missing a `## Marker Convention` heading at line 417; corrected via `awk`, cross-verified via the live check output) |
| 6 | A 4th file not named in the issue is also near-exhausted | `wc -l scripts/checks/doc-health.check.ts` → 217; same glob-class budget 218 | **217/218 — 1 line (0.46%) headroom.** Tighter than any file the issue names — the "policy makes exhaustion the default" claim is under-stated, not over-stated |
| 7 | Colocated-test convention for these two files | `find scripts -iname "*content-gates*"` → `scripts/verify.content-gates.test.ts` (263 lines); no dedicated `facts.test.ts` exists; `DOC_HEALTH_THRESHOLDS` (also in facts.ts) is tested via `scripts/verify.doc-health.test.ts` | Tests for both Touch-Paths live at `scripts/verify.content-gates.test.ts` — sibling to `scripts/verify.ts`, **not** literally next to `content-gates.check.ts`. Delegation brief's "colocated `scripts/**/*.test.ts`" holds; "no top-level `tests/` dir" also holds |
| 8 | `bun run verify` fails hard on any `ok:false` | `Read scripts/verify.ts:30-32` (`exitCodeFromVerifyResults`) | `results.some((r) => !r.ok) ? 1 : 0` — any hard-gate failure exits the whole `verify` script non-zero |
| 9 | An advisory (`ok:true`-always, conditional-`detail`) WARN pattern already exists in this codebase | `Read scripts/checks/queue-coherence.check.ts:5-9,112-116` | `queue-coherence.check.ts` (issue #570) is exactly this shape: "Advisory (WARN) — `ok: true` always... this check will fire on accumulated... drift, and blocking on it would wedge the campaign." This plan reuses that established pattern rather than inventing a new one (`V-INT-01`) |
| 10 | `EXPECTED_CHECK_COUNT` will need to bump | `Read scripts/lib/build/facts.ts:122` (`= 60`); `Read scripts/checks/content-gates.check.ts:128` (`runChecks = (): CheckResult[] => [checkContentGate()]`, currently 1 element) | Adding a second `CheckResult` to this domain's `runChecks()` return moves the file's contribution from 1 to 2, so the global total moves **60 → 61**. Flagged per the delegation brief: this is the wave's most collision-prone line |
| 11 | A flat percentage threshold is derivable from real history, not hand-picked | Scoped `git log --numstat -- <file>` (4 separate scoped calls, no repo-wide scan) over `planner.md`, `worker-schemas.md`, `playbook.check.ts`, `doc-health.check.ts` | Largest **normal** (non-initial-creation, non-large-refactor) single-commit net LOC addition observed: **+69** lines to `worker-schemas.md` (7.3% of its 950 budget), **+30** lines to `playbook.check.ts` (13.8% of the 218 glob-class budget), **+27** lines to `planner.md` (7.7% of its 350 section budget). See § Options below for how this grounds the 85% figure |

## Touch-Paths

- `scripts/lib/build/facts.ts` — add `CONTENT_GATE_WARN_RATIO`, bump `EXPECTED_CHECK_COUNT` 60→61. **This file is the wave's declared hot-file exclusive slot for issue #545 — no other in-flight unit may touch it until this PR merges.**
- `scripts/checks/content-gates.check.ts` — add `findContentGateWarnings`, change `checkContentGate`'s return shape and `runChecks`'s output from 1 to 2 `CheckResult`s.
- `scripts/verify.content-gates.test.ts` — the colocated test for both files above (see Claims Verified row 7; there is no separate `facts.test.ts` to touch).

No `src/**` file split is recommended as part of *this* issue — see § Options, Option (c).

## Documentation Impact

None under `documentation/`. `ADR-007-drift-proof-toolchain-reseating.md` (lines 49, 89, 159) and
`check-utils-blast-radius.md:60` both reference `content-gates.check.ts`, but only its unchanged
imports (`root`, `read`, `CheckResult`) and its original R3′ mechanism — neither needs an edit
since this plan is purely additive (a new advisory `CheckResult`, no change to what
`content-gates.check.ts` imports or how the hard gate behaves). Per AC #1 ("a decision is
recorded, including if it is 'no change' and why"), the decision itself is recorded inline in
`scripts/lib/build/facts.ts`'s new `CONTENT_GATE_WARN_RATIO` doc-comment, extending the exact
comment-table convention `CONTENT_GATE_BUDGETS` already uses for its own decision history (facts.ts:73-101)
— a dedicated `documentation/decisions/` ADR would be disproportionate to a single additive ratio
constant on an existing gate (`V-PARETO-01`/`V-KISS-01`). Search-before-write (`doc-governance.md`)
confirmed no existing doc is dedicated to this narrow mechanism that would need updating in place.

## Critical Files

- `scripts/lib/build/facts.ts` — not sensitive in the auth/database sense, but it is this repo's
  declared single-source-of-truth for numeric facts (own header comment, `V-GROUND-01`) with 8+
  documented consumers, and the delegation brief names it this wave's hot-file exclusive slot.
  Extra care here is about collision/SSOT integrity, not data sensitivity — listed so
  `critical_files_exist` (Step 8) has something concrete to Glob-check.

## Codebase Conventions

| Concern | Convention | Citation |
|---|---|---|
| Advisory (WARN) `CheckResult` shape | `ok: true` always; `detail` present only when something to report | `scripts/checks/queue-coherence.check.ts:112-116` |
| Hard-gate (BLOCK) `CheckResult` shape | `ok: false` with `detail` on violation, unchanged by this plan | `scripts/checks/content-gates.check.ts:122-123` (existing `V-CONTENTGATE-01` branch) |
| Domain `runChecks(): CheckResult[]` entrypoint contract | Pure, no side effects, glob-discovered by `scripts/verify.ts`; any array-length change to a domain's `runChecks()` bumps `EXPECTED_CHECK_COUNT` | `scripts/checks/content-gates.check.ts:126-128`; `scripts/lib/build/facts.ts:113-122` (JSDoc above `EXPECTED_CHECK_COUNT`) |
| Numeric/derived "fact" declaration | Declared exactly once in `facts.ts` with a comment documenting its measured derivation; never restated as an inline literal at a consumption site | `scripts/lib/build/facts.ts:1-9` (file header), mirrored by the existing `CONTENT_GATE_BUDGETS` comment table (facts.ts:73-101) and `DOC_HEALTH_THRESHOLDS` (facts.ts:124-138) |
| Test file location for a `scripts/checks/*.check.ts` domain | `scripts/verify.<domain>.test.ts`, not colocated next to the `.check.ts` file | Confirmed pattern across 33 files (`scripts/verify.doc-health.test.ts`, `scripts/verify.playbook.test.ts`, `scripts/verify.content-gates.test.ts` itself, etc.) |
| Fence-aware, all-headings section boundary parsing | `parseSectionLineCounts` scans every `boundaryPattern` match in the file, not just "the next one after a known start" — do not assume consecutive headings when reasoning about section spans (this plan's own first-pass manual measurement got this wrong; see Claims Verified row 4/5) | `scripts/checks/content-gates.check.ts:21-38` |

## Database/API Schema Changes

N/A — no database or public API schema changes. This touches internal build/verify tooling only
(a new exported pure function, a new constant, a new advisory `CheckResult`).

## Execution Strategy & Stop Conditions

- **Hot-file collision on `facts.ts`**: if applying the `EXPECTED_CHECK_COUNT` or
  `CONTENT_GATE_WARN_RATIO` edit produces a merge conflict against another concurrent PR (the
  orchestrator's hot-file slot discipline should prevent this, but this is the single most
  collision-prone line in the campaign per the delegation brief) — **abort the merge and escalate
  to the orchestrator**; do not hand-resolve by guessing which edit should win.
- **Hard-gate regression**: if the new integration test (`runChecks()` returns
  `V-CONTENTGATE-01.ok === true` against the real repo, unchanged from today's baseline in Claims
  Verified row 5) ever fails after the code change — **halt immediately**; this plan is additive
  only, and AC #3 forbids any budget-value change. A hard-gate regression means the refactor
  altered existing behavior, not just added new behavior.
- **Warn-ratio math drift**: if, at implementation time, a fresh `wc -l` on the three named files
  no longer matches the Claims Verified table (another PR landed in between and changed their line
  counts) — **re-measure and update the `CONTENT_GATE_WARN_RATIO` doc-comment's cited numbers
  before merging**; do not ship a decision-record comment that cites stale evidence.
- **Zero-warning surprise**: if the new `V-CONTENTGATE-02` fires with an *empty* `detail` against
  the live repo at implementation time (i.e., none of the 4 files in Claims Verified rows 2, 3, 4,
  6 are within 85% anymore) — **do not force a warning to appear**; instead flag this in the PR
  description as a genuine, welcome change of circumstances, and note it does not invalidate the
  mechanism (a WARN test using synthetic fixtures still proves the logic works).

## Task Breakdown

- [ ] **TDD Baseline Verification**: Run `scripts/verify.content-gates.test.ts` (scoped, not the
  full suite) to confirm today's green state before any edit. — **AC**: baseline test run
  reported, pass count quoted in completion evidence.
- [ ] **Write Failing Tests**: In `scripts/verify.content-gates.test.ts`, add a
  `findContentGateWarnings` describe block mirroring the existing `findContentGateViolations`
  block (scripts/verify.content-gates.test.ts:181-229), covering: (a) a section/file between 85%
  and 100% of budget inclusive → warns; (b) below 85% → no warning; (c) already over 100%
  (already a hard `V-CONTENTGATE-01` violation) → not double-reported by
  `findContentGateWarnings`; (d) exactly at 100% (the `planner.md`-at-350 shape, passes the hard
  check, `loc === budget`) → still warns. — **AC**: new tests exist and fail (import error:
  `findContentGateWarnings` and `CONTENT_GATE_WARN_RATIO` do not exist yet) before implementation.
- [ ] **Implement Minimal Logic**:
  - `scripts/lib/build/facts.ts`: add `export const CONTENT_GATE_WARN_RATIO = 0.85;` directly
    below `CONTENT_GATE_BUDGETS`, with a doc-comment citing issue #545, the four measured
    single-PR deltas from Claims Verified row 11, and the three-option decision record (raise
    rejected per AC #3; reserve-headroom-on-landing rejected as disproportionate complexity for a
    problem three unplanned-but-beneficial extractions already show is tolerable when surfaced
    early; accept-as-intended rejected because 4 real files sit within 5% of ceiling today).
    Bump `EXPECTED_CHECK_COUNT` from `60` to `61` (facts.ts:122).
  - `scripts/checks/content-gates.check.ts`: add `findContentGateWarnings` (exported, same
    parameter shape as `findContentGateViolations` plus a `warnRatio: number` parameter) directly
    below `findContentGateViolations` (after line 106). Update `checkContentGate` to also
    accumulate warnings and return `CheckResult[]` (both `V-CONTENTGATE-01`, semantics unchanged,
    and `V-CONTENTGATE-02`, `ok: true` always with conditional `detail`). Update `runChecks` (line
    128) to `(): CheckResult[] => checkContentGate()` (drop the wrapping array literal now that
    `checkContentGate` itself returns the array).
  — **AC**: previously-failing tests now pass; `EXPECTED_CHECK_COUNT` (61) matches
  `scripts/checks/*.check.ts`'s real total contribution; no file outside Touch-Paths modified;
  every existing `findContentGateViolations`/`parseSectionLineCounts`/`resolveContentGateTargets`/
  `checkZeroSections` test in `scripts/verify.content-gates.test.ts` still passes unmodified.
- [ ] **Update the live-repo integration test**: extend the existing "CONTENT_GATE_BUDGETS
  integration" describe block (scripts/verify.content-gates.test.ts:231-263) with a new test
  importing `runChecks` from `content-gates.check.ts` directly, asserting it returns exactly 2
  `CheckResult`s, `V-CONTENTGATE-01.ok === true` (no hard-gate regression against the real repo —
  operationalizes the Execution Strategy "Hard-gate regression" stop condition as a permanent
  test) and `V-CONTENTGATE-02.detail` is defined and non-empty (operationalizes AC #4 — "the three
  files above are checked for current headroom" — as a living, re-run-every-CI assertion rather
  than a one-time manual check). — **AC**: test passes against real repo content at implementation
  time; if it needs adjustment because line counts drifted since planning, the Execution
  Strategy's "Warn-ratio math drift" stop condition applies.
- [ ] **Verify Integrity**: Run `scripts/verify.content-gates.test.ts` (scoped) and lint on the 3
  touched files. — **AC**: scoped suite green and lint clean, both quoted in completion evidence;
  additionally confirm no other file in the repo hardcodes the literal `60` as a stand-in for
  `EXPECTED_CHECK_COUNT` (scoped grep for `EXPECTED_CHECK_COUNT` consumers, not a repo-wide LOC
  scan) — `scripts/verify.ts` is the only expected consumer per Claims Verified row 10.
- [ ] **PR description follow-up note (no code change, Scout Protocol)**: state explicitly that
  `src/agents/planner.md` § Plan Complexity Tracks & Sections remains at exactly 350/350 (0%
  headroom, Claims Verified row 4) even after PR #538, and recommend the orchestrator file a
  follow-up quick-win issue to split that section before its next edit — `planner.md` is
  deliberately **not** a Touch-Path of this plan (a split is a separate, larger unit of work
  requiring its own worktree and a full platform-target rebuild). — **AC**: PR description
  contains this finding and recommendation verbatim (grep-verifiable by the reviewer).

## Sprint Contract

1. `findContentGateWarnings` exists, is exported, and its 4 synthetic-fixture test cases (85-100%
   warns, <85% silent, already-over-100% not double-reported, exactly-100% still warns) all pass.
2. `CONTENT_GATE_WARN_RATIO = 0.85` is declared once in `facts.ts` with a decision-record
   doc-comment citing issue #545 and the real measured single-PR deltas that justify 85% (not a
   hand-set number).
3. `EXPECTED_CHECK_COUNT` is `61`, matching `content-gates.check.ts`'s `runChecks()` now returning
   2 elements instead of 1.
4. `runChecks()` from `content-gates.check.ts`, called against the real repo, returns
   `V-CONTENTGATE-01.ok === true` (zero regression to the hard gate — no ceiling raised, no
   existing behavior changed, AC #3) and a non-empty `V-CONTENTGATE-02.detail` (AC #4, the
   near-ceiling files identified in Claims Verified are now visibly surfaced).
5. No file outside the 3 declared Touch-Paths is modified; `src/agents/planner.md` is untouched by
   this PR — its 0%-headroom finding is documented as a follow-up recommendation only.
6. For any task above with no narrower AC stated, the definition of done is: all tests and
   linters pass.

## Quality Gate Results

| Check | Result |
|---|---|
| `touch_paths_declared` | PASS — 3 files declared above, all pre-existing |
| `schema_baseline` | PASS — no schema changes; § Database/API Schema Changes states N/A explicitly |
| `ac_mapping` | PASS — every `## Task Breakdown` item carries a `— **AC**:` machine-verifiable criterion |
| `critical_files_exist` | PASS — `scripts/lib/build/facts.ts` (§ Critical Files) confirmed on disk via `wc -l` in Claims Verified row 10 |
| `mitigation_concrete` | PASS — every § Execution Strategy bullet pairs a named trigger with a concrete "abort/halt/re-measure/flag" action; no bare "monitor"/"watch for"/"be careful" language |
