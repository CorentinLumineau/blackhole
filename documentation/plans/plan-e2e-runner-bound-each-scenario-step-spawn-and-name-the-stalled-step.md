---
type: plan
summary: "Bound each e2e scenario-step spawnSync with a 30 s timeout and name the stalled step (issue #2571)"
status: archived
outcome: implemented
review_trigger: "on issue-close #2571"
created: 2026-12-17
last_updated: 2026-12-17
---

# Plan - Issue #2571

## Objective

Bound every scenario-step `spawnSync` in `scripts/lib/e2e/runner.ts` so a stuck step fails as itself, by name, instead of hanging until bun test's 60 s per-test timeout kills the whole test anonymously.

Design:
- Export `STEP_TIMEOUT_MS = 30_000` (stays under bun test's 60 s per-test timeout).
- `runScenario(scenarioDir, options)` gains an optional `stepTimeoutMs` (default `STEP_TIMEOUT_MS`).
- Scenario-step `spawnSync` calls get `timeout` plus `killSignal: 'SIGKILL'`; an `ETIMEDOUT` error throws `e2e scenario <id>, step <n> (<run>) did not exit within <ms> ms`.

Scope note: the issue's second item (disable auto gc and maintenance in `SANDBOX_GIT_ENV`) is dropped as already covered. `runScenario` builds its sandbox through `withTempGitRepo` (`scripts/lib/test-fixtures.ts:221`), whose repo config already sets `maintenance.auto=false` and `gc.auto=0`; the scenario origin is a URL with no remote repo.

## Touch-Paths
- `scripts/lib/e2e/runner.ts`
- `scripts/lib/e2e/runner.test.ts`

## Documentation Impact
None — internal test-harness timeout; no documented behavior or companion doc changes.

## Task Steps
1. Red: in `runner.test.ts`, run a real scenario with `stepTimeoutMs: 1` and assert it rejects with the `e2e scenario <id>, step <n> (<run>) did not exit within 1 ms` message; assert `STEP_TIMEOUT_MS < 60_000`.
2. Green: in `runner.ts`, export `STEP_TIMEOUT_MS`, add `stepTimeoutMs` to `runScenario` options, pass `timeout` + `killSignal: 'SIGKILL'` to the step `spawnSync` (line ~319), and throw the named error when `ran.error?.code === 'ETIMEDOUT'`.
3. Confirm committed e2e goldens are untouched (no golden file in the diff).

## Acceptance Criteria
1. **AC**: a real-scenario test with `stepTimeoutMs: 1` fails with the message `e2e scenario <id>, step <n> (<run>) did not exit within 1 ms` (`runner.test.ts`).
2. **AC**: `STEP_TIMEOUT_MS` is under 60 000 (asserted in `runner.test.ts`).
3. **AC**: committed e2e goldens are unchanged (CI's `e2e.test.ts` passes; no golden in the diff).

## Verification
CI on the PR (ci-first-verification); no local full suite.

