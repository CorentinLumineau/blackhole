---
type: plan
summary: "Make the weekly-only --catchup pace-gate test falsifiable"
status: archived
outcome: implemented
review_trigger: "on issue-close #2008"
created: 2026-12-06
last_updated: 2026-12-06
---
# Plan - Issue #2008

## Objective
Make the weekly-only `--catchup` pace-gate test (`scripts/lib/pace-gate.test.ts:401`) falsifiable (V-TEST-11): it must fail without `--catchup` and at `5d83e49d6`, pass at `main`. Pareto: gain 5, effort 1, priority 50.

## Touch-Paths
- `scripts/lib/pace-gate.test.ts`

## Documentation Impact
None — test-only change, no public API or doc affected.

## Task Steps
1. Replace the cache in the weekly-only test with a weekly-only window that breaches the day compartment: `{ rate_limits: { seven_day: { used_percentage: 56, resets_at: WEEK_START + 7 * DAY } } }` (same shape as `wk(56)` minus `five_hour`). `setup(null)` already records a baseline whose day share is 15 at 40 used, so day spend is 16 and the plain gate returns `STOP-NEW` (cf. test at line 372 and `dayBase`, line 183).
2. Keep the `utimesSync` freshness touch.
3. Add a control assertion: running the same args WITHOUT `--catchup` yields `verdict: 'STOP-NEW'` (proves the fixture exercises the compartment).
4. With `--catchup`, assert `verdict != 'STOP-NEW'`, `concurrency >= 1`, and `reasons.join()` contains `compartments skipped` (emitted at `scripts/pace-gate.ts:80`, only when `--catchup` is set).
5. Run only this file: `with-test-lock bun test scripts/lib/pace-gate.test.ts`. Red-before-green: temporarily drop `--catchup` from the call (and/or check out `5d83e49d6` for `scripts/pace-gate.ts`) and quote the failure; restore and quote the pass. Put both in the PR body.
6. Do not touch pace-gate behaviour (Out of scope per issue). Control run must precede the catchup run, since the no-catchup run rewrites `pace-baseline.json`; use a fresh `setup(null)` for each run or run catchup first.

## Task Breakdown
- [ ] **Write failing-first fixture**: weekly-only breaching cache plus control and `compartments skipped` assertions. — **AC**: test fails when `--catchup` is removed from the call; the control run returns `STOP-NEW`.
- [ ] **Verify green at main**: scoped run of `scripts/lib/pace-gate.test.ts`. — **AC**: all tests in the file pass, output quoted; red-before-green evidence in the PR body.
