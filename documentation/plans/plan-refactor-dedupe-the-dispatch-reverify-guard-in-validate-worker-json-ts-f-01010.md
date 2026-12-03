---
type: plan
summary: "Dedupe the implementer dispatch-reverify guard in validate-worker-json.ts into one helper"
status: archived
outcome: implemented
review_trigger: "on issue-close #1849"
created: 2026-12-03
last_updated: 2026-12-03
---

# Plan - Issue #1849

## Objective

Dedupe the implementer dispatch-reverify guard in `scripts/validate-worker-json.ts` (V-DRY-02). Pareto: gain 3, effort 1, priority 30 (at the floor, proceeds). Behavior unchanged.

## Touch-Paths

- `scripts/validate-worker-json.ts`
- `scripts/validate-worker-json.test.ts`

## Task Steps

1. In `validate-worker-json.ts`, add one helper next to `reverifyDispatch`, e.g. `dispatchErrors(role: Role, dispatch: DispatchCheck, payload: unknown): string[]`, holding the guard once: returns `reverifyDispatch(dispatch.campaignDir, dispatch.issue, payload)` when `role === 'implementer' && dispatch.campaignDir !== null && dispatch.issue !== null`, else `[]`. Move the `DispatchCheck` type above it.
2. In `runCli` and `runRecoverTranscript`, replace the 3-line `if` block with `errors.push(...dispatchErrors(role, dispatch, <payload|workerJson>))`.
3. Tests first (red-before-green is not possible for a pure refactor; the tests pin current behavior): in `validate-worker-json.test.ts` add, via the existing `runValidateWorkerCli` helper, two cases using a temp campaign dir holding only `config.json` (no recorded route, so the dispatch is refused) and the valid `implementer-complete.json` fixture payload:
   - `--role implementer --json <payload> --campaign-dir <dir> --issue 1849` exits 1 and stderr contains `V-AUTO-03`.
   - `--role implementer --recover-transcript <jsonl holding the same payload fenced> --campaign-dir <dir> --issue 1849` exits 1 and stderr contains `V-AUTO-03`.
   Add a third negative control: same `--json` call with `--role router` is not refused for dispatch (guard stays implementer-only), if a valid router fixture exists.

## Acceptance Criteria

- **AC1**: `grep -c "reverifyDispatch(" scripts/validate-worker-json.ts` shows exactly one call site (inside the helper) plus the definition; both `runCli` and `runRecoverTranscript` call the helper.
- **AC2**: the two new tests assert exit code 1 and `V-AUTO-03` in stderr for the CLI path and the recover-transcript path; CI runs `scripts/validate-worker-json.test.ts` green (no local run, CI verifies).
- **AC3**: `git diff --name-only origin/main` lists only the two Touch-Paths files.

## Codebase Conventions

- Reuse `reverifyDispatch`, `DispatchCheck`, `printValidationErrors` as they are; no new module (V-KISS-01).
- Tests use the file's existing `runValidateWorkerCli`, `readFixture` and tmpdir `beforeEach/afterEach` patterns; no mocks.
- No issue numbers in source comments (V-DOC-06); the issue number may appear in a test name only.
- `validate-worker-json.ts` has no build-output copies; no dist trees affected.

## Documentation Impact

None - internal refactor, no public behavior or doc change.

## Quality Gate Results

Quick track: touch_paths_declared PASS (2 files); schema_baseline PASS (no schema change).
