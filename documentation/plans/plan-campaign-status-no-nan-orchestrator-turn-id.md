---
type: plan
summary: "Plan to stop parseCheckpointFrontmatter emitting NaN for a null, empty or non-numeric orchestrator_turn_id"
status: archived
outcome: implemented
review_trigger: "on issue-close #2634"
created: 2026-12-20
last_updated: 2026-12-20
issue: 2634
---

# Plan - Issue #2634

## Objective

`parseCheckpointFrontmatter` (`scripts/lib/campaign-status/checkpoint.ts:13`) does `Number(val)` on `orchestrator_turn_id`. A checkpoint written with `orchestrator_turn_id: null` (or an empty/non-numeric value) yields `NaN`, which `NaN ?? '—'` does not rescue, so the dashboard (`dashboard.ts:416`) prints `Turn: NaN`. Root cause: the parser coerces without checking the result. Fix at the parser: set `orchestrator_turn_id` only when `Number(val)` is finite, leaving it `undefined` otherwise. `dashboard.ts:416` already renders `undefined` as `—` and `campaign-resume-signal.ts:300` already maps `undefined` to `null`, so neither needs a change. Harder alternative considered (render-site `Number.isNaN` guard in `dashboard.ts`): rejected, it leaves `NaN` in `CheckpointMeta` for every other consumer.

## Touch-Paths

- `scripts/lib/campaign-status/checkpoint.ts`
- `scripts/campaign-status.test.ts` (existing `describe('parseCheckpointFrontmatter')`, line 217)
- `scripts/lib/campaign-status/dashboard.ts` only if the render test shows `—` is not produced (not expected)
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact

None — internal parser fix, no documented behavior changes.

## Task Steps

1. RED: in `scripts/campaign-status.test.ts` add tests to `parseCheckpointFrontmatter`: frontmatter with `orchestrator_turn_id: null`, with an empty value, and with `orchestrator_turn_id: abc` each yield `meta.orchestrator_turn_id === undefined`; the existing `7` case stays `7`.
2. GREEN: in `checkpoint.ts` replace line 13 with a parse that assigns only when finite, e.g. `const n = Number(val); if (val !== '' && Number.isFinite(n)) meta.orchestrator_turn_id = n;` (keep the `else if` chain intact).
3. Verify locally (CI-first): typecheck the two touched files and run ONE file, `bun test scripts/campaign-status.test.ts`, through `with-test-lock` after the pre-flight gate; never the full suite.

## Acceptance Criteria

- **AC**: `bun test scripts/campaign-status.test.ts -t parseCheckpointFrontmatter` passes, including the three new null/empty/non-numeric cases asserting `orchestrator_turn_id` is `undefined` (fails before step 2, passes after).
- **AC**: `grep -n "Number(val)" scripts/lib/campaign-status/checkpoint.ts` shows no unguarded assignment to `orchestrator_turn_id` (scope: that file only; no exemptions).
- **AC**: the existing `orchestrator_turn_id: 7` case still returns `7`.

## Pareto

Gain 3, Effort 1, Priority 30 (meets the floor).
