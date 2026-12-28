---
type: plan
summary: "[Kaizen] Extract budget and catchup pacing row builders out of 479-line launch-summary.ts"
status: archived
outcome: implemented
review_trigger: "on issue-close #3351"
created: 2026-12-25
last_updated: 2026-12-25
issue: "#3351"
track: skip
route: {"task_type":"refactor","plan_mode":"skip","security_review_required":false}
---

# Plan - Issue #3351

## Objective
Issue #3351 needs no implementation plan: its route is `plan_mode: skip` (`task_type: refactor`), and it asks for the budget and catchup pacing row builders to be extracted from the 479-line `scripts/lib/campaign-status/launch-summary.ts` into a sibling `launch-budget-rows.ts`.

## Touch-Paths
N/A — skip track makes no code changes.

## Why-no-plan
This record was written after the implementation; it is not a plan that preceded the code.

- **Implementation**: PR #3360, branch `claude/issue-3351`, head `2032c93bfd9ac5abfa1b1c559e680c213d9e44cd`. This lane wrote the code.
- **What it does**: a new `scripts/lib/campaign-status/launch-budget-rows.ts` holds the Budget row and the catchup Pacing row, and exports `CatchupInput`, `rowSettings`, `budgetRow` and `pacingRow`; `budgetConsequence`, `forecastText` and the other helpers stay private to it. `launch-summary.ts` imports from the new module and is 311 lines at the head.
- **Difference from the issue's fix direction**: the issue proposes re-exporting the public functions from `launch-summary.ts`; the change adds no such re-export, and `launch-cli.ts` and the specs import from `launch-budget-rows.ts` instead.
- **Source files**: `scripts/lib/campaign-status/launch-budget-rows.ts`, `scripts/lib/campaign-status/launch-summary.ts`, `scripts/lib/campaign-status/launch-cli.ts`.
- **Specs**: the Budget row cases move from `launch-summary.test.ts` to a new `launch-budget-rows.test.ts`.

## Rollback
N/A — this record changes no code. The code change is carried by PR #3360.
