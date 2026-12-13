---
type: plan
summary: "Apply an optional --gh-budget verdict in wave planning and pace logging (issue 2264)"
status: archived
outcome: implemented
review_trigger: "on issue-close #2264"
created: 2026-12-11
last_updated: 2026-12-11
---

# Plan - Issue #2264

## Objective
`wave-plan.ts` takes an optional `--gh-budget <json|file>` verdict and `planWave` applies it: `back-off` caps `slots` to 1, `stop` sets `pause: true` and `slots: 0` (actions kept), `ok` and `unavailable` leave slots unchanged. Absent flag means no gh-budget input, `gh-budget` never enters `missingGates`. `pace-log.ts` already records the verdict and does not exit 2 on a missing flag (`scripts/pace-log.ts` `parseVerdict('gh-budget', false, ...)`); the remaining pace-log work is `wave-plan.ts check`'s automatic append, which passes `null` today. Playbooks that compute a gh-budget verdict pass it. Priority estimate: Gain 5, Effort 3 = 40 (>= 30; owner ruling BR-2264 asks for it).

## Touch-Paths
- `scripts/lib/pareto-order.ts`
- `scripts/wave-plan.ts`
- `scripts/lib/wave-plan.ts`
- `scripts/lib/pareto-order.test.ts`
- `scripts/wave-plan.test.ts`
- `src/references/orchestrator-runtime.md`
- `src/references/phase-loop.md`
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
`src/references/orchestrator-runtime.md` (§ Spawn: pass the gh-budget verdict to `wave-plan.ts plan`/`check`) and `src/references/phase-loop.md` line naming `--pace`, `--usage`, `--resource`. No consumer invocation changes.

## Task Steps
1. Add `ghBudget?: GhBudgetInput | null` to `WaveInput` (`scripts/lib/pareto-order.ts`, type from `scripts/lib/pace-log.ts`, which already owns `GhBudgetInput` and `isGhBudgetVerdict`; reuse, no new type).
2. In `planWave`: `pause` also true when `ghBudget?.verdict === 'stop'`; slot cap `ghBudget?.verdict === 'back-off' ? 1 : parallelMax` joins the existing `Math.min` (same shape as `paceSlots`). `missingGates` stays `['pace','usage','resource']` only.
3. `scripts/wave-plan.ts`: add `gh-budget` to `PLAN_FLAGS` and USAGE; parse via `gateFlag(flags['gh-budget'], 'gh-budget')`, exit 2 when present but not `isGhBudgetVerdict`; set `input.ghBudget`. In `checkMain` pass it as the 7th `buildPaceRecord` arg instead of `null`.
4. `scripts/lib/wave-plan.ts` `buildReceipt`: include `ghBudget` in the `inputs_digest` only when given, so receipt ids for runs without the flag stay byte-identical.
5. Docs: add `--gh-budget '<gh-budget JSON>'` (optional) to the two playbook invocations above.
6. Tests first (red before green).

## Task Breakdown
- [ ] **TDD baseline**: run `bun test scripts/lib/pareto-order.test.ts scripts/wave-plan.test.ts scripts/lib/wave-plan.test.ts scripts/lib/pace-log.test.ts`. — **AC**: pass counts quoted before edits.
- [ ] **Failing tests**: `pareto-order.test.ts` (extend the `gates` fixture near line 324): `back-off` gives `slots` 1 with parallelMax 4; `stop` gives `pause: true`, `slots: 0`, `actions` still present; `ok` and `unavailable` equal the no-flag plan; no `ghBudget` leaves `missingGates` as `['pace','usage','resource']` with a heavy candidate and never contains `gh-budget`. `wave-plan.test.ts` CLI: `plan --gh-budget '{"verdict":"stop",...}'` prints `pause:true`; omitted flag exits 0; malformed `--gh-budget` exits 2; `check --gh-budget` writes `gh_budget` into `pace-log.jsonl`; `check` without it still writes `gh_budget: null`. `scripts/lib/wave-plan.test.ts`: digest unchanged without the flag, differs with it. — **AC**: each new test fails for the missing-feature reason before implementation.
- [ ] **pace-log missing-flag coverage**: confirm `scripts/lib/pace-log.test.ts` already has a case for `pace-log.ts` run without `--gh-budget` that exits 0 with `gh_budget: null` (it does for the record builder at line ~145); add a CLI-level case only if absent. — **AC**: a test invoking `scripts/pace-log.ts` with no `--gh-budget` asserts exit 0 and `gh_budget: null`.
- [ ] **Implement** steps 1-5. — **AC**: new tests pass; `git diff --name-only` lists only Touch-Paths and generated dist trees.
- [ ] **Build + verify**: `bun run build`, then `bun test` for the four files above and lint/typecheck as the repo's scripts define. — **AC**: all green, output quoted.

## Quality Gate Results
(Quick Track: Standard-only checks not applicable.) touch_paths_declared: PASS. schema_baseline: PASS (no schema change; `WaveInput` gains an optional field, `WavePlan` shape unchanged).
