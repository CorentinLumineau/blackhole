---
type: plan
summary: "record-route.ts accepts the router adoption trigger: add adoption to TRIGGERS (issue #2653)"
status: archived
outcome: implemented
review_trigger: "on issue-close #2653"
created: 2026-12-21
last_updated: 2026-12-21
---

# Plan - Issue #2653: record-route.ts rejects router `trigger: "adoption"`

## Objective
`record-route.ts` accepts a router result carrying `trigger: "adoption"` (checkpoint defined at `src/agents/router.md:61`, ADR-084), so adoption and no-route recovery paths stop forcing a hand-rewritten `initial`. Pareto: gain=5 effort=2 priority=45.

## Touch-Paths
- `scripts/lib/worker-json/constants.ts` (add `adoption` to `TRIGGERS`, line 53; sole code SSOT, validators derive from it)
- `scripts/record-route.test.ts` (new case)
- `scripts/validate-worker-json.test.ts` (new valid-fixture case beside line 665)
- `fixtures/worker-json/router-routed-adoption.json` (new fixture, copy of `router-routed-needs-analysis.json` with `trigger: "adoption"`, `revision: 2`)
- `src/references/worker-schemas.md` (line 282 trigger enum row)
- `src/references/findings-ledger.md` (line 281 trigger enum row; fix "four re-route checkpoints" wording only if it now miscounts)
- plus all generated dist trees per `scripts/lib/build/targets.ts`
- `documentation/plans/plan-record-route-accepts-the-router-adoption-trigger.md` (this plan, carried from the staged manifest)

## Documentation Impact
`worker-schemas.md` and `findings-ledger.md` (src) list the enum and are touched. `documentation/`: no live doc lists route triggers; only this plan is added.

## Task Steps
1. Test first (red): in `scripts/record-route.test.ts` add `records a router adoption-trigger route`: `record(routeFile({status:'routed', trigger:'adoption', route:{...route(), revision:2}}))` expects code 0, stdout `{recorded:true,id:'R-00001',issue:7}`, and `routing_decisions[0].trigger === 'adoption'` in `findings-ledger.json`. Confirm it fails with the enum error.
2. Add fixture `fixtures/worker-json/router-routed-adoption.json` and `test('valid routed with adoption trigger', () => expectValid('router', 'router-routed-adoption.json'))` in `scripts/validate-worker-json.test.ts`.
3. Add `'adoption'` to `TRIGGERS` in `constants.ts`.
4. Add `\| \`adoption\`` to the enum cells in `src/references/worker-schemas.md:282` and `src/references/findings-ledger.md:281`.
5. Run `bun run build` to regenerate dist trees (export PATH=$HOME/.bun/bin:$PATH); do not hand-edit generated trees.
6. Run only the two scoped tests (`bun test scripts/record-route.test.ts scripts/validate-worker-json.test.ts`) via with-test-lock; leave the full suite to CI.

## Acceptance Criteria (machine-verifiable)
- **AC1**: `record-route.ts` exits 0 for a routed file with `trigger: "adoption"`; verified by the new `record-route.test.ts` case (red before step 3, green after).
- **AC2**: `validate-worker-json` accepts `fixtures/worker-json/router-routed-adoption.json`; verified by the new `validate-worker-json.test.ts` case.
- **AC3**: `rg -n "analysis-landed" src/references/worker-schemas.md src/references/findings-ledger.md` enum rows each also contain `adoption` (scope: those two files, no exemptions).

## Notes
- Data-structure citation: `TRIGGERS` is consumed as an enum membership list by the worker-json validator (value strings only, `as const` array of trigger names); the new test goes through the real CLI so no orientation assumption is made.
- The plan was staged to `.blackhole/staged/2653/` and carried into the PR by `scripts/carry-staged-artifacts.ts`.

## Quality Gate Results (Quick)
- touch_paths_declared: PASS
- schema_baseline: PASS (enum extension only, additive)
