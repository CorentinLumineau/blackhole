---
issue: #105
plan_base_commit: 1a9905c68ce9e3baa37a6aeb92697837cc4a1adf
track: quick
---

# Plan - Issue #105

## Objective

`scripts/validate-worker-json.ts` has two optional-field enum guards that share the pattern
`if ('field' in data && isString(data.field)) { pushEnumError(...) }`. When the field is present
but **not** a string (e.g. `execution_mode: 42`, `track: 42`), the `isString` check silently
fails the `&&`, the whole `if` body is skipped, and **no error is pushed at all** — the payload
validates as clean even though it carries a type-confused field. This is distinct from the
`requireField()`-based required-field checks elsewhere in the file (e.g. `status`), which always
push an `"expected string"` error on type mismatch because `requireField` itself contains the
negative branch.

Confirmed on `origin/main` (`1a9905c`, includes #107's `track:design` exclusion in the `ready`
branch and #95/#118's `validateRouter`/`validateRoute` additions — local `main` was 4 commits
behind and has been read via `git show origin/main:...` for this plan; PR must be based on
`origin/main`, not stale local `main`):

- `validatePlanner()`, `blocked` branch, line 152:
  ```ts
  if ('track' in data && isString(data.track)) {
    pushEnumError(errors, 'track', data.track, TRACKS);
    if (data.track === 'design') {
      requireField(errors, data, 'plan_path', isString, 'string');
    }
  }
  ```
- `validateImplementer()`, `complete` branch, line 179:
  ```ts
  if ('execution_mode' in data && isString(data.execution_mode)) {
    pushEnumError(errors, 'execution_mode', data.execution_mode, EXECUTION_MODES);
  }
  ```

Both silently no-op when the field is present-but-wrong-typed. No test covers either case today.

**Audited and ruled out of scope** (per issue's explicit ask): #118's new `validateRouter()` /
`validateRoute()` functions do **not** introduce this pattern. Every optional/required field in
both functions goes through either `requireField()` (which always pushes an `"expected <type>"`
error on type mismatch — see `route.task_type`, `route.plan_mode`, `data.trigger`, all of `route`'s
boolean fields) or an explicit `isObject`/type-negation check that pushes an error on failure (e.g.
`if (!('confidence' in route)) { ... } else if (!isObject(route.confidence)) { errors.push(...) }`).
Confirmed via `grep -n " in data && \| in route && \| in obj &&"` against
`origin/main:scripts/validate-worker-json.ts` — the only two matches of the vulnerable shape are
the `track` and `execution_mode` guards above; the two other `'field' in data && ...` matches
(`new_findings`, `filed_issues` — lines 184/188) already use the negated form
(`!Array.isArray(...)`, `!isNumberArray(...)`) that correctly pushes an error on type mismatch, so
they are not affected by this bug and are out of scope.

Fix: for both guards, split the `in data` check from the `isString` check so a present-but-wrong-type
field always pushes an explicit `"<field>: expected string"` error (matching `requireField`'s
existing message format exactly), and only runs the enum/nested checks when the type is actually
correct.

Pareto (from issue): Gain 6 × (11 − Effort 2) = 54 ≥ 30 — gate passes, no re-scoring needed.

Out of scope: `TRACKS`, `EXECUTION_MODES`, `pushEnumError`, `requireField`, `validateRouter`,
`validateRoute`, and every other guard in the file are unchanged. This plan touches only the two
named `if` blocks.

## Touch-Paths

Issue-declared touch-paths (exact — no additions needed for this fix):

- `scripts/validate-worker-json.ts`
- `scripts/validate-worker-json.test.ts`
- `fixtures/worker-json/`

## Critical Files

- `scripts/validate-worker-json.ts` — SSOT structural gate for every campaign worker handoff
  (planner/implementer/reviewer/router). Touch only the two named `if` blocks inside
  `validatePlanner()`'s `blocked` branch and `validateImplementer()`'s `complete` branch; do not
  restructure either function or touch any other branch/guard.

## Codebase Conventions

- **Type-mismatch message format**: mirror `requireField()`'s exact wording —
  `` `${field}: expected ${typeLabel}` `` — e.g. `'track: expected string'`,
  `'execution_mode: expected string'`. Do not invent new phrasing (V-INT-01).
- **Error accumulation, not early return**: every check in this file pushes to the shared
  `errors` array and continues; it never throws or returns early on one failed check. The new
  type-mismatch branch must follow this — `errors.push(...)`, not a thrown exception.
- **No new abstraction for 2 call sites**: do not extract a shared `checkOptionalStringField()`
  helper. Two call sites with slightly different downstream logic (one has a nested
  `design`/`plan_path` check, one does not) do not justify a new function — inline the
  `if (!isString(...))`/`else` split at each site (V-KISS-01, V-YAGNI-03: no premature
  single-purpose abstraction).
- **Fixture-pair convention** (`worker-schemas.md` "Fixture pairs for each role", `#94`/`#103`
  precedent): every new validator branch gets a fixture + a matching `expectInvalid` test case in
  `scripts/validate-worker-json.test.ts`. Naming: `planner-blocked-track-type-confusion.json` and
  `implementer-complete-execution-mode-type-confusion.json` (mirrors the existing
  `implementer-complete-bad-execution-mode.json` invalid-enum-value fixture, but for a type
  mismatch rather than an invalid string value — keep the two failure modes as separate fixtures
  so regression coverage distinguishes "wrong type" from "wrong enum member").
- **Test placement**: add the new planner test inside `describe('validateWorker planner', ...)`
  immediately after `'valid blocked'`; add the new implementer test inside
  `describe('validateWorker implementer', ...)` immediately after `'invalid execution_mode enum'`.
  Do not create new `describe` blocks for these two test cases.

## Database/API Schema Changes

Not a schema change — this is a validator *behavior* fix (tightening an existing gate), not a
change to the worker-JSON public contract shape. `TRACKS`, `EXECUTION_MODES`, and every field
name/type in `worker-schemas.md` are unchanged: both `track` and `execution_mode` are already
documented there as string-typed enums. This fix does not alter what values are valid — it makes
an already-invalid case (wrong JSON type) actually get flagged instead of silently passing. No
`## API Contract` table needed.

## Execution Strategy & Stop Conditions

- TDD is mandatory and mechanically checkable here: add both fixtures and their `expectInvalid`
  test cases **first**, run `bun test`, and confirm **both new tests fail red** (current code
  returns `errors: []` for a numeric `track`/`execution_mode`, so `.length` is `0`, not `> 0`)
  before touching `validate-worker-json.ts`. This is the entire point of the issue — prove the
  silent-skip exists before fixing it.
- After the fix, confirm both new tests pass green, and confirm **all** existing planner and
  implementer tests still pass unchanged — the fix must not perturb the `blocked` branch's
  existing `design`/`plan_path` nested check, nor any `EXECUTION_MODES` enum-value check.
- Because local `main` is 4 commits behind `origin/main` (missing #106, #116, #117, #118), the
  implementer MUST branch from `origin/main` (`1a9905c` or later), not local stale `main` —
  branching from stale `main` would silently drop `validateRouter`/`validateRoute` and reopen a
  merge conflict. Do not attempt to force-reconcile local `main`'s pre-existing uncommitted
  changes (`documentation/decisions/INDEX.md`, `documentation/audits/`,
  `documentation/decisions/ADR-004-adaptive-phase-routing.md`) — those are unrelated in-flight
  work from another session; leave them untouched and branch from `origin/main` directly.
- If implementing this reveals a third `'field' in data && isType(...)` guard beyond the two named
  here (i.e. the audit above missed one), **stop** and treat it as a new finding rather than
  silently expanding scope — this plan's fix is scoped to exactly two guards.
- Do not touch `TRACKS`, `EXECUTION_MODES`, `pushEnumError`, `requireField`, `validateRouter`,
  `validateRoute`, `validateReviewer`, or the `ready` branch of `validatePlanner()` — this is a
  two-guard, same-pattern fix (V-KISS-01, V-SCOPE-02).

## Task Breakdown

- [ ] **TDD Baseline Verification**: On `origin/main` (`1a9905c` or later), run `bun test` and
      confirm all existing tests pass (in particular every test in `describe('validateWorker
      planner', ...)` and `describe('validateWorker implementer', ...)`) before touching any file.
- [ ] **Write Failing Tests First (V-TEST-01/02)**:
      Add `fixtures/worker-json/planner-blocked-track-type-confusion.json`:
      ```json
      {
        "status": "blocked",
        "failing_checks": ["touch_paths_declared"],
        "clarification_markers": 1,
        "track": 42
      }
      ```
      Add `fixtures/worker-json/implementer-complete-execution-mode-type-confusion.json`:
      ```json
      {
        "status": "complete",
        "pr_number": 42,
        "branch": "blackhole/issue-298",
        "tests_passed": true,
        "touch_paths_honored": true,
        "execution_mode": 42,
        "new_findings": [],
        "filed_issues": []
      }
      ```
      In `scripts/validate-worker-json.test.ts`, add to `describe('validateWorker planner', ...)`
      immediately after `'valid blocked'`:
      ```ts
      test('invalid blocked track type confusion', () =>
        expectInvalid('planner', 'planner-blocked-track-type-confusion.json'));
      ```
      And to `describe('validateWorker implementer', ...)` immediately after `'invalid
      execution_mode enum'`:
      ```ts
      test('invalid execution_mode type confusion', () =>
        expectInvalid('implementer', 'implementer-complete-execution-mode-type-confusion.json'));
      ```
      Run `bun test` and **confirm both new tests fail** (red) — current code returns
      `errors: []` for both fixtures because the `isString` guard silently skips a numeric field.
- [ ] **Implement Minimal Logic**: In `scripts/validate-worker-json.ts`:
      1. `validatePlanner()`'s `blocked` branch — replace:
         ```ts
         if ('track' in data && isString(data.track)) {
           pushEnumError(errors, 'track', data.track, TRACKS);
           if (data.track === 'design') {
             requireField(errors, data, 'plan_path', isString, 'string');
           }
         }
         ```
         with:
         ```ts
         if ('track' in data) {
           if (!isString(data.track)) {
             errors.push('track: expected string');
           } else {
             pushEnumError(errors, 'track', data.track, TRACKS);
             if (data.track === 'design') {
               requireField(errors, data, 'plan_path', isString, 'string');
             }
           }
         }
         ```
      2. `validateImplementer()`'s `complete` branch — replace:
         ```ts
         if ('execution_mode' in data && isString(data.execution_mode)) {
           pushEnumError(errors, 'execution_mode', data.execution_mode, EXECUTION_MODES);
         }
         ```
         with:
         ```ts
         if ('execution_mode' in data) {
           if (!isString(data.execution_mode)) {
             errors.push('execution_mode: expected string');
           } else {
             pushEnumError(errors, 'execution_mode', data.execution_mode, EXECUTION_MODES);
           }
         }
         ```
      Restricted strictly to these two blocks — no other lines in the file change.
- [ ] **Verify Integrity**: Run `bun test` (full suite) and confirm: (a) both new tests now pass
      green; (b) all pre-existing tests in `describe('validateWorker planner', ...)`,
      `describe('validateWorker implementer', ...)`, and every other describe block still pass
      unchanged; (c) run `bun run build && bun run verify` and confirm exit 0 with no unrelated
      regressions (`git status` shows only the declared Touch-Paths changed after `bun run build`).

## Sprint Contract

Done when:
1. `scripts/validate-worker-json.ts`'s `validatePlanner()` `blocked` branch rejects
   `{status: "blocked", ..., track: 42}` with a non-empty error array containing
   `'track: expected string'`.
2. `scripts/validate-worker-json.ts`'s `validateImplementer()` `complete` branch rejects
   `{status: "complete", ..., execution_mode: 42}` with a non-empty error array containing
   `'execution_mode: expected string'`.
3. Both new fixtures exist and `scripts/validate-worker-json.test.ts` has matching
   `expectInvalid` test cases, observed red before the fix and green after (TDD evidence, not
   just a green suite at the end).
4. `bun test` passes in full — no regressions to any planner/implementer/reviewer/router test.
5. `bun run build && bun run verify` exits 0.
6. Diff touches only the 3 declared Touch-Paths — no edits to `TRACKS`, `EXECUTION_MODES`,
   `pushEnumError`, `requireField`, `validateRouter`, `validateRoute`, or any other guard/branch.
7. PR is based on `origin/main` (post-#118), not stale local `main`, and PR body contains
   `Closes #105` (V-GIT-01).
