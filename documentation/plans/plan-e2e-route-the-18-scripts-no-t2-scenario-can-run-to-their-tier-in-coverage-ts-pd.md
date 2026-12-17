---
type: plan
summary: "Route the 18 scripts no T2 scenario can run to their tier via SCRIPT_TIER_ROUTES in coverage.ts (PD-54), shrinking the e2e coverage baseline (issue #2564)"
status: archived
outcome: implemented
review_trigger: "on issue-close #2564"
created: 2026-12-17
last_updated: 2026-12-17
---
# Plan - Issue #2564

## Objective

Route the 18 scripts no T2 scenario can run meaningfully to the tier that exercises them, so the e2e coverage baseline stops listing them as uncovered. Part of #2465. Retroactive plan: the work is delivered and reviewed in PR #2565.

Design (PD-54, resolved as recommended, `decisions.resolve: recommended`, `autonomy.mode: full`): a per-unit tier route. `SCRIPT_TIER_ROUTES` in `scripts/lib/e2e/coverage.ts` maps a script id to `{tier, reason}` (optional `test`), like `REVIEWER_TIER` for V-codes. Each routed script keeps its own matrix row.
- A T1 route is covered when the test file it names exists (`scripts/<id>.test.ts` by default, or the route's `test`).
- A T5 route (`eval-live`) needs an eval-case tag and stays in the baseline until then.
- Routes are an explicit input to `buildInventory` and `evaluateCoverage`; only `loadInventory` and the V-E2E-01 check's defaults pass the committed table, so test fixtures stay isolated.
- A route naming no script fails V-E2E-01.
- `e2e/behaviours.md` documents the rule.

## Touch-Paths
- `e2e/behaviours.md`
- `e2e/coverage-baseline.json`
- `scripts/checks/e2e-coverage.check.ts`
- `scripts/lib/e2e/coverage-inputs.ts`
- `scripts/lib/e2e/coverage.test.ts`
- `scripts/lib/e2e/coverage.ts`
- `scripts/verify.e2e-coverage.test.ts`

## Documentation Impact
`e2e/behaviours.md` § Units documents the route rule (in the Touch-Paths). No other companion doc changes.

## Task Steps
1. Add `SCRIPT_TIER_ROUTES` (18 entries, each `{tier, reason}`) and `buildInventory({testFiles, scriptRoutes})` in `scripts/lib/e2e/coverage.ts`; mark a T1 route covered when its test file exists.
2. Fail V-E2E-01 in `evaluateCoverage` for a route naming no script.
3. Pass the committed table from `loadInventory` (`coverage-inputs.ts`) and the check's default inputs (`e2e-coverage.check.ts`).
4. Add unit tests (`coverage.test.ts`, `verify.e2e-coverage.test.ts`).
5. Regenerate `e2e/coverage-baseline.json` with `bun run scripts/e2e-inventory.ts --write-baseline` and document the rule in `e2e/behaviours.md`.

## Acceptance Criteria
1. **AC**: `bun run scripts/e2e-inventory.ts` prints `script T1 17/17`, `script T2 104/104` and `script T5 0/1`.
2. **AC**: `e2e/coverage-baseline.json` loses the 17 T1-routed scripts; `script:eval-live` stays.
3. **AC**: unit tests cover a routed script moving rows, T1 coverage evidenced by its unit test, a T5 route needing a tag, and a stale route failing the check.

## Verification
CI on PR #2565 (ci-first-verification); no local full suite.
