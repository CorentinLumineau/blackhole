---
issue: #103
plan_base_commit: 80df52ea7ff6b6741b3828442e121a7ecc5bcf21
track: quick
---

# Plan - Issue #103

## Objective

`scripts/validate-worker-json.ts`'s `validatePlanner()` `ready` branch enum-checks `data.track`
against the full `TRACKS = ['quick', 'standard', 'skip', 'design']` constant (line 17, checked at
line 131) with no track-specific exclusion. ADR-004 mandates the `design` track is **always**
`status: blocked` — "no confidence bypass, human always decides" — so a payload shaped
`{status: "ready", track: "design", ...}` must never validate. Today it does: `design` is a
member of `TRACKS`, so `pushEnumError` at line 131 finds no violation, and the `ready` branch has
no additional rule rejecting `track === 'design'`. This is a live gate gap once #93/#95 wire real
planner dispatch — a hallucinated or malformed spawn output claiming `status: ready, track:
design` would currently pass schema validation and could reach `queue.json` promotion.

Fix: in `validatePlanner()`'s `ready` branch, after the existing `track` enum check, add an
explicit rejection when `data.track === 'design'` (push an error string; do not throw or early
return — consistent with every other check in this function, which accumulates into the shared
`errors` array).

Pareto (from issue): Gain 7 × (11 − Effort 2) = 63 ≥ 30 — gate passes, no re-scoring needed.

Out of scope: the `blocked` branch's existing `track === 'design'` handling (lines 142-147,
landed in #94) is correct and untouched — it already requires `plan_path` when `track: design`
appears under `status: blocked`, which is the only status the design track is allowed to report.
This plan touches only the `ready` branch. No change to `TRACKS`, `PLANNER_STATUSES`, or any
other role's validator (`validateImplementer`, `validateReviewer`).

## Touch-Paths

Issue-declared touch-paths (exact — no additions needed for this fix):

- `scripts/validate-worker-json.ts`
- `scripts/validate-worker-json.test.ts`
- `fixtures/worker-json/`

## Critical Files

- `scripts/validate-worker-json.ts` — SSOT structural gate for every campaign worker handoff
  (planner/implementer/reviewer). This is the exact file ADR-004's "no confidence bypass" gate
  depends on for the design track once live dispatch lands (#93/#95). Touch only the `ready`
  branch inside `validatePlanner()` (lines 127-136); do not restructure the function or touch the
  `blocked` branch's existing design handling.

## Codebase Conventions

- **Enum + extra-rule pattern**: `validatePlanner()` already demonstrates the exact pattern to
  follow, in the `blocked` branch: `pushEnumError(errors, 'track', data.track, TRACKS)` followed
  by an `if (data.track === 'design') { ... }` block that pushes an additional error. Mirror this
  in the `ready` branch — do not invent a new conditional shape or a second enum constant
  (V-INT-02: `pushEnumError`/direct `errors.push` are the only two error-accumulation primitives
  used in this file; reuse them).
- **Error accumulation, not early return**: every check in `validatePlanner()` pushes to the
  shared `errors` array and continues — it never throws or returns early on a single failed
  check, so multiple problems in one payload are all reported together. The new design-track
  rejection must follow this: `errors.push('track: design track must never report status ready
  (ADR-004: design is always blocked)')`, not a thrown exception or early return.
- **Fixture-pair convention** (`worker-schemas.md` "Fixture pairs for each role", `#94`
  precedent): every new validator branch gets a fixture + a matching `expectInvalid` test case in
  `scripts/validate-worker-json.test.ts`. Mirror the exact naming pattern already in
  `fixtures/worker-json/`: `planner-ready-invalid-track.json` (existing, unrelated enum-value
  case) → this issue adds `planner-ready-invalid-design-track.json` (new, track is a *valid* enum
  member but *invalid* for this status). Content should mirror `planner-ready.json`'s shape with
  `track` swapped to `"design"`.
- **Test placement**: add the new test inside the existing `describe('validateWorker planner',
  ...)` block in `scripts/validate-worker-json.test.ts`, immediately after the `'invalid track
  enum'` test — do not create a new `describe` block for one test case.

## Database/API Schema Changes

Not a schema change — this is a validator *behavior* fix (tightening an existing gate), not a
change to the worker-JSON public contract shape. `TRACKS`, `PLANNER_STATUSES`, and every field
name/type in `worker-schemas.md` are unchanged. No `## API Contract` table is needed: the `ready`
branch's `track` field already documents `quick | standard | skip | design` as its value set in
`worker-schemas.md` — this fix does not remove `design` from the enum, it adds a cross-field rule
(`status: ready` + `track: design` together are invalid) that was previously unenforced. If, while
implementing, `worker-schemas.md`'s planner section is found to state or imply that `status:
ready` is valid for `track: design`, add one clarifying sentence there — but this is not expected
(`worker-schemas.md`'s existing design-track example already only shows `status: blocked`).

## Execution Strategy & Stop Conditions

- TDD is mandatory and mechanically checkable here: add the fixture
  (`planner-ready-invalid-design-track.json`) and its `expectInvalid` test case **first**, run
  `bun test`, and confirm it **fails red** (current code has no rejection, so
  `validateWorker('planner', data).length` is `0`, not `> 0`) before touching
  `validate-worker-json.ts`. This is a checkpoint, not optional ceremony — the whole point of
  this issue is that the current code silently accepts the bad payload.
- After the fix, confirm the same test passes green, and confirm **all** existing planner tests
  (`valid ready`, `valid blocked`, `invalid missing plan_path on ready`, `invalid track enum`,
  `valid ready skip`, `valid blocked design`, `invalid blocked design missing plan_path`) still
  pass unchanged — the fix must not perturb any other branch.
- If implementing this reveals `worker-schemas.md` needs a doc update beyond a single clarifying
  sentence (i.e., a structural rewrite), **stop** — that would mean the design-track contract
  itself is ambiguous beyond this issue's scope, and should be raised as a separate finding, not
  folded into this fix.
- Do not touch the `blocked` branch, `TRACKS`, `PLANNER_STATUSES`, `validateImplementer`, or
  `validateReviewer` — this is a single-branch, single-condition fix (V-KISS-01, V-SCOPE-02).

## Task Breakdown

- [ ] **TDD Baseline Verification**: On base commit `80df52ea`, run `bun test` and confirm all
      existing tests pass (in particular the 7 tests already in `describe('validateWorker
      planner', ...)`) before touching any file.
- [ ] **Write Failing Test First (V-TEST-01/02)**: Add fixture
      `fixtures/worker-json/planner-ready-invalid-design-track.json`:
      ```json
      {
        "status": "ready",
        "plan_path": ".blackhole/plans/issue-18.md",
        "track": "design",
        "failing_checks": [],
        "clarification_markers": 0
      }
      ```
      Add to `scripts/validate-worker-json.test.ts`, inside `describe('validateWorker planner',
      ...)`, immediately after the `'invalid track enum'` test:
      ```ts
      test('invalid ready with design track', () =>
        expectInvalid('planner', 'planner-ready-invalid-design-track.json'));
      ```
      Run `bun test` and **confirm this specific test fails** (red) — the current `ready` branch
      accepts this payload because `design` is a valid `TRACKS` member and no additional rule
      excludes it for `status: ready`.
- [ ] **Implement Minimal Logic**: In `scripts/validate-worker-json.ts`, inside `validatePlanner()`'s
      `if (status === 'ready') { ... }` block, immediately after the existing `track` enum check
      (after line 132's closing `}`), add:
      ```ts
      if (data.track === 'design') {
        errors.push('track: design track must never report status ready (ADR-004: design is always blocked)');
      }
      ```
      Restricted strictly to this one branch — no other lines in the file change.
- [ ] **Verify Integrity**: Run `bun test` (full suite) and confirm: (a) the new
      `'invalid ready with design track'` test now passes green; (b) all pre-existing tests in
      `describe('validateWorker planner', ...)` and every other describe block still pass
      unchanged; (c) run `bun run build && bun run verify` and confirm exit 0 with no unrelated
      regressions (this file is not build-mirrored, so no mirror regeneration is expected from
      this change — verify that assumption holds, i.e. `git status` shows only the 3 touched
      files after `bun run build`).

## Sprint Contract

Done when:
1. `scripts/validate-worker-json.ts`'s `validatePlanner()` `ready` branch rejects
   `{status: "ready", track: "design"}` with a non-empty error array.
2. `fixtures/worker-json/planner-ready-invalid-design-track.json` exists and
   `scripts/validate-worker-json.test.ts` has a matching `expectInvalid` test case, observed red
   before the fix and green after (TDD evidence, not just a green suite at the end).
3. `bun test` passes in full — no regressions to any other planner/implementer/reviewer test.
4. `bun run build && bun run verify` exits 0.
5. Diff touches only the 3 declared Touch-Paths — no edits to `TRACKS`, `PLANNER_STATUSES`, the
   `blocked` branch, or any other role's validator.
