---
issue: #135
plan_base_commit: c1a5331d143cff3f5ab43852997aba3e54764679
track: quick
---

# Plan - Issue #135

## Objective

`scripts/validate-worker-json.ts`'s `validateImplementer()` (line 171) documents two optional
fields in `worker-schemas.md` § Implementer (`task_type`, `escalation_trigger` — both added by
#113, Decision Record 4) that carry **zero validation today**. Confirmed by reading
`validateImplementer()` on `origin/main` (`c1a5331`): the `complete` branch only checks
`pr_number`/`branch`/`tests_passed`/`touch_paths_honored`/`execution_mode`; the function has no
`blocked`-status branch at all, and `task_type`/`escalation_trigger` are referenced nowhere in the
file outside the `TASK_TYPES` constant (line 21, currently only consumed by `validateRoute()`).

Add:
1. `task_type` enum validation — reuse `TASK_TYPES` (`['feature', 'bugfix', 'refactor', 'docs']`,
   line 21) **verbatim**, per the issue's explicit scope note. `task_type` is a general optional
   field (schema table: "no, optional" — no status qualifier, and `implementer.md`'s example shows
   it on a `status: complete` payload), so validate it the same way `new_findings`/`filed_issues`
   already are: an unconditional top-level check, not nested inside the `complete` branch.
2. `escalation_trigger` enum validation — new constant `ESCALATION_TRIGGERS =
   ['failed_attempts', 'touch_paths_overrun']`. Per the issue's scope note this is "scoped to
   `status: blocked` payloads" (confirmed by `worker-schemas.md`: "only meaningful on `status:
   blocked`", and `implementer.md`'s blocked-status example). `validateImplementer()` currently has
   no `blocked` branch — this plan adds one, containing only this one check (no other blocked-status
   field is documented as required, so nothing else goes in that branch).

**Bug-class avoidance (the actual point of this plan)**: #105 (PR #123, merged) found and fixed a
silent-skip bug in this same file — the pattern `if ('field' in data && isString(data.field)) {
pushEnumError(...) }` skips the `if` body entirely (no error pushed) when the field is present but
not a string, e.g. `execution_mode: 42` validated as clean. Confirmed the fix is live on
`origin/main`: `validateImplementer()`'s `execution_mode` check (lines 187-193) now uses the split
form:
```ts
if ('execution_mode' in data) {
  if (!isString(data.execution_mode)) {
    errors.push('execution_mode: expected string');
  } else {
    pushEnumError(errors, 'execution_mode', data.execution_mode, EXECUTION_MODES);
  }
}
```
Both new checks in this plan MUST follow this exact split shape (`in data` check separated from
the type check, explicit `errors.push('<field>: expected string')` on type mismatch, `pushEnumError`
only in the `else`) — never the `&&`-chained shorthand. This is the single most important
correctness requirement of this plan; reintroducing the `&&` shorthand for a brand-new field would
recreate the exact bug class #105 just closed, in the same file, one PR later.

Pareto: Gain 5 (closes a documented-but-unvalidated gap on two fields that are also on the
already-unvalidated `blocked` status path — real but not urgent, since #113 confirmed nothing
produces these fields yet) × (11 − Effort 2) (mechanical, mirrors an existing in-file pattern
exactly, ~15 LOC) = 45 ≥ 30 — gate passes.

Out of scope (per issue's own "Sequencing" section): wiring orchestrator/router `task_type`
computation or dispatch (#93/#95-adjacent), and any behavior change to `execution_mode`, `track`,
`validateRouter`, `validateRoute`, `validatePlanner`, `validateReviewer`, or
`validateInvestigator` — this plan touches only `validateImplementer()`.

## Touch-Paths

Issue-declared touch-paths (exact — no additions needed):

- `scripts/validate-worker-json.ts`
- `scripts/validate-worker-json.test.ts`
- `fixtures/worker-json/`

## Critical Files

- `scripts/validate-worker-json.ts` — SSOT structural gate for every campaign worker handoff
  (planner/implementer/reviewer/router/investigator). Touch only `validateImplementer()`: add the
  `ESCALATION_TRIGGERS` constant (next to `TASK_TYPES`, line 21), add the unconditional `task_type`
  check, and add a new `if (data.status === 'blocked')` branch containing only the
  `escalation_trigger` check. Do not restructure the function, the `complete` branch, or any other
  `validate*()` function.

## Codebase Conventions

- **Type-mismatch message format**: mirror `requireField()`'s exact wording —
  `` `${field}: expected ${typeLabel}` `` — i.e. `'task_type: expected string'` and
  `'escalation_trigger: expected string'`. Do not invent new phrasing (V-INT-01).
- **No `&&`-chained optional-field guards** (V-INT-02/#105 regression guard): every new optional
  enum check must use the split `if ('field' in data) { if (!isString(...)) { errors.push(...) }
  else { pushEnumError(...) } }` shape — see the `execution_mode` block (lines 187-193) as the
  canonical in-file example to copy structurally.
- **Error accumulation, not early return**: every check in this file pushes to the shared `errors`
  array and continues; never throws or returns early on one failed check.
- **Reuse `TASK_TYPES` verbatim** (issue's explicit instruction) — do not redefine a parallel
  constant or copy its literal values; import/reference the existing `const TASK_TYPES` at line 21.
- **New constant naming/placement**: add `ESCALATION_TRIGGERS` immediately after `TASK_TYPES`
  (line 21), same `as const` array-literal style as every other enum constant in the file
  (`PLANNER_STATUSES`, `TRACKS`, `EXECUTION_MODES`, etc.) — no new pattern.
- **`pushEnumError` reuse**: both new checks call the existing `pushEnumError(errors, field, value,
  allowed)` helper — do not write a bespoke enum-membership check.
- **No new abstraction for 2 call sites** (V-KISS-01/V-YAGNI-03): do not extract a shared
  `checkOptionalEnumField()` helper for `task_type`/`escalation_trigger`/`execution_mode`. Three
  call sites with different scoping (one unconditional, one `complete`-scoped, one `blocked`-scoped)
  do not justify a new function — inline each check at its site, matching existing style.
- **Fixture-pair convention** (`worker-schemas.md` "Fixture pairs for each role", #94/#103/#105
  precedent): every new validator branch gets fixture(s) + matching `expectValid`/`expectInvalid`
  test case(s) in `scripts/validate-worker-json.test.ts`. Naming mirrors the existing
  `execution_mode` fixture family exactly, substituting the field name:
  - `implementer-complete-task-type.json` (valid: `task_type: "bugfix"` alongside existing
    required `complete` fields)
  - `implementer-complete-bad-task-type.json` (invalid enum value, e.g. `"task_type":
    "not-a-real-type"`)
  - `implementer-complete-task-type-type-confusion.json` (`"task_type": 42` — the #105 bug-class
    regression case)
  - `implementer-blocked.json` (new base valid fixture: `{"status": "blocked"}` — no
    `blocked`-status implementer fixture exists yet; needed as the "valid blocked, no
    escalation_trigger" baseline since the field is optional)
  - `implementer-blocked-escalation-trigger.json` (valid: `status: "blocked"`,
    `escalation_trigger: "failed_attempts"`)
  - `implementer-blocked-bad-escalation-trigger.json` (invalid enum value)
  - `implementer-blocked-escalation-trigger-type-confusion.json` (`"escalation_trigger": 42` — the
    #105 bug-class regression case)
- **Test placement**: add all new implementer test cases inside `describe('validateWorker
  implementer', ...)`, after the existing `execution_mode` tests (after `'invalid execution_mode
  type confusion'`) — do not create new `describe` blocks.

## Database/API Schema Changes

Not a schema change — `task_type` and `escalation_trigger` are already documented in
`src/references/worker-schemas.md` § Implementer (added by #113) with their exact enum values and
optionality. This plan makes the validator enforce what the schema doc already specifies; it does
not add, remove, or rename any field, and does not change `TASK_TYPES`'s or any other constant's
values. No `## API Contract` table needed — `worker-schemas.md` itself is unchanged by this plan.

## Execution Strategy & Stop Conditions

- TDD is mandatory and mechanically checkable: add all 7 fixtures and their matching test cases
  **first**, run `bun test`, and confirm every new `expectInvalid`/`expectValid` case behaves as
  expected against **current** (unpatched) code — i.e. `implementer-complete-task-type.json` and
  `implementer-blocked.json`/`implementer-blocked-escalation-trigger.json` currently pass
  `expectValid` trivially (no validation exists yet, so anything "validates clean"), while the 4
  `expectInvalid` cases (bad enum ×2, type confusion ×2) currently **fail red** — the fixtures
  validate as `errors: []` even though they carry the bad value, because no check exists yet. This
  red state is the proof the gap is real, mirroring #105's TDD evidence requirement.
- After implementing the two checks, confirm all 7 new tests pass green, and confirm **every**
  pre-existing test in `describe('validateWorker implementer', ...)` and every other describe block
  still passes unchanged — the new `blocked` branch and the unconditional `task_type` check must
  not perturb the existing `complete` branch or any other role's validator.
- **Hard gate on the split-guard shape**: before marking the implementation step done, grep the
  diff for `' in data &&'` — if either new check uses the `&&`-chained shorthand instead of the
  split `if (...) { if (!isString) {...} else {...} }` form, this is a direct regression of #105's
  fix and must be corrected before proceeding, not deferred.
- If implementing this reveals `task_type` or `escalation_trigger` is referenced with a different
  scoping than assumed here (e.g. `escalation_trigger` needs to be valid on `status: complete` too),
  **stop** and treat it as a new finding — this plan's scoping is derived directly from
  `worker-schemas.md`'s and `implementer.md`'s current documented examples, not from guessing.
- Do not touch `EXECUTION_MODES`, the `execution_mode` check, `pushEnumError`, `requireField`,
  `validatePlanner`, `validateRouter`, `validateRoute`, `validateReviewer`, or
  `validateInvestigator` — this is a two-field, one-function addition (V-KISS-01, V-SCOPE-02).
- Branch from `origin/main` (`c1a5331` or later) — do not branch from a stale local `main`
  (mirrors #105's precedent; verify with `git fetch --prune && git log origin/main -1` before
  branching if any doubt).

## Task Breakdown

- [ ] **TDD Baseline Verification**: On `origin/main` (`c1a5331` or later), run `bun test` and
      confirm all existing tests pass before touching any file.
- [ ] **Write Failing Tests First (V-TEST-01/02)**: Add the 7 fixtures below to
      `fixtures/worker-json/`, then add matching test cases to `scripts/validate-worker-json.test.ts`
      inside `describe('validateWorker implementer', ...)` after `'invalid execution_mode type
      confusion'`. Run `bun test` and confirm the 4 `expectInvalid` cases fail red (current code
      returns `errors: []` for all of them since no check exists yet).

      `fixtures/worker-json/implementer-complete-task-type.json`:
      ```json
      {
        "status": "complete",
        "pr_number": 42,
        "branch": "blackhole/issue-298",
        "tests_passed": true,
        "touch_paths_honored": true,
        "task_type": "bugfix",
        "new_findings": [],
        "filed_issues": []
      }
      ```
      `fixtures/worker-json/implementer-complete-bad-task-type.json`:
      ```json
      {
        "status": "complete",
        "pr_number": 42,
        "branch": "blackhole/issue-298",
        "tests_passed": true,
        "touch_paths_honored": true,
        "task_type": "not-a-real-type",
        "new_findings": [],
        "filed_issues": []
      }
      ```
      `fixtures/worker-json/implementer-complete-task-type-type-confusion.json`:
      ```json
      {
        "status": "complete",
        "pr_number": 42,
        "branch": "blackhole/issue-298",
        "tests_passed": true,
        "touch_paths_honored": true,
        "task_type": 42,
        "new_findings": [],
        "filed_issues": []
      }
      ```
      `fixtures/worker-json/implementer-blocked.json`:
      ```json
      {
        "status": "blocked"
      }
      ```
      `fixtures/worker-json/implementer-blocked-escalation-trigger.json`:
      ```json
      {
        "status": "blocked",
        "escalation_trigger": "failed_attempts"
      }
      ```
      `fixtures/worker-json/implementer-blocked-bad-escalation-trigger.json`:
      ```json
      {
        "status": "blocked",
        "escalation_trigger": "not-a-real-trigger"
      }
      ```
      `fixtures/worker-json/implementer-blocked-escalation-trigger-type-confusion.json`:
      ```json
      {
        "status": "blocked",
        "escalation_trigger": 42
      }
      ```
      Test cases (`scripts/validate-worker-json.test.ts`):
      ```ts
      test('valid complete with task_type', () =>
        expectValid('implementer', 'implementer-complete-task-type.json'));
      test('invalid task_type enum', () =>
        expectInvalid('implementer', 'implementer-complete-bad-task-type.json'));
      test('invalid task_type type confusion', () =>
        expectInvalid('implementer', 'implementer-complete-task-type-type-confusion.json'));
      test('valid blocked', () => expectValid('implementer', 'implementer-blocked.json'));
      test('valid blocked with escalation_trigger', () =>
        expectValid('implementer', 'implementer-blocked-escalation-trigger.json'));
      test('invalid escalation_trigger enum', () =>
        expectInvalid('implementer', 'implementer-blocked-bad-escalation-trigger.json'));
      test('invalid escalation_trigger type confusion', () =>
        expectInvalid('implementer', 'implementer-blocked-escalation-trigger-type-confusion.json'));
      ```
- [ ] **Implement Minimal Logic**: In `scripts/validate-worker-json.ts`:
      1. Add the new constant immediately after `TASK_TYPES` (line 21):
         ```ts
         const ESCALATION_TRIGGERS = ['failed_attempts', 'touch_paths_overrun'] as const;
         ```
      2. In `validateImplementer()`, add a new `blocked` branch immediately after the existing
         `complete` branch (after its closing `}`, before the `new_findings` check):
         ```ts
         if (data.status === 'blocked') {
           if ('escalation_trigger' in data) {
             if (!isString(data.escalation_trigger)) {
               errors.push('escalation_trigger: expected string');
             } else {
               pushEnumError(errors, 'escalation_trigger', data.escalation_trigger, ESCALATION_TRIGGERS);
             }
           }
         }
         ```
      3. In `validateImplementer()`, add the unconditional `task_type` check after the new
         `blocked` branch, before the existing `new_findings` check:
         ```ts
         if ('task_type' in data) {
           if (!isString(data.task_type)) {
             errors.push('task_type: expected string');
           } else {
             pushEnumError(errors, 'task_type', data.task_type, TASK_TYPES);
           }
         }
         ```
      Restricted strictly to these three additions — no other lines in the file change.
- [ ] **Verify Integrity**: Run `bun test` (full suite) and confirm: (a) all 7 new tests pass green;
      (b) every pre-existing test across all `describe` blocks still passes unchanged; (c) run
      `bun run build && bun run verify` and confirm exit 0, with `git status` showing only the
      declared Touch-Paths changed after `bun run build`.
- [ ] Grep the diff for `' in data &&'` in `scripts/validate-worker-json.ts` and confirm zero
      matches inside the two new checks (bug-class regression guard — see Execution Strategy).

## Sprint Contract

Done when:
1. `validateImplementer()` rejects `{status: "complete", ..., task_type: "not-a-real-type"}` and
   `{status: "complete", ..., task_type: 42}`, both with a non-empty error array — the latter
   containing exactly `'task_type: expected string'`.
2. `validateImplementer()` rejects `{status: "blocked", escalation_trigger: "not-a-real-trigger"}`
   and `{status: "blocked", escalation_trigger: 42}`, both with a non-empty error array — the
   latter containing exactly `'escalation_trigger: expected string'`.
3. `validateImplementer()` accepts `{status: "complete", ..., task_type: "bugfix"}` and
   `{status: "blocked", escalation_trigger: "failed_attempts"}` (and bare `{status: "blocked"}`)
   with `errors: []`.
4. All 7 new fixtures exist with matching `scripts/validate-worker-json.test.ts` cases, observed
   red (for the 4 invalid cases) before the fix and green after — TDD evidence, not just a green
   suite at the end.
5. Neither new check uses the `&&`-chained `'field' in data && isString(data.field)` shorthand
   (#105 bug-class regression guard) — both use the split `if (...) { if (!isString) {...} else
   {...} }` form.
6. `bun test` passes in full — no regressions to any planner/implementer/reviewer/router/
   investigator test.
7. `bun run build && bun run verify` exits 0.
8. Diff touches only the 3 declared Touch-Paths — no edits to `EXECUTION_MODES`, the
   `execution_mode` check, `pushEnumError`, `requireField`, or any other `validate*()` function.
9. PR is based on `origin/main` (post-`c1a5331`), and PR body contains `Closes #135` (V-GIT-01).
