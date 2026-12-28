---
type: plan
summary: "[Kaizen] Extract OS process-table inspection and bounded execution helpers out of 414-line scripts/lib/test-ci.ts"
status: archived
outcome: implemented
review_trigger: "on issue-close #3318"
created: 2026-12-25
last_updated: 2026-12-25
issue: "#3318"
track: skip
route: {"task_type":"refactor","plan_mode":"skip","security_review_required":false}
---

# Plan - Issue #3318

## Objective
Issue #3318 needs no implementation plan: its route is `plan_mode: skip` (`task_type: refactor`), and it asks for the process-table inspection and bounded execution helpers of `scripts/lib/test-ci.ts` to move into a module of their own (the issue proposes `scripts/lib/bounded-process.ts`), re-exported from the original module.

## Touch-Paths
N/A — skip track makes no code changes.

## Why-no-plan
This record was written after the implementation, while the review was in progress; it is not a plan that preceded the code.

- **Implementation**: PR #3327, branch `antigravity/issue-3318`, head `0fbdf423c44db1749449d7414c7db620e0ebd006`. Another campaign lane wrote the code.
- **What it does**: moves those helpers and their constants into `scripts/lib/test-ci.process.ts`, which `scripts/lib/test-ci.ts` imports and never the reverse. The PR gives, for this name instead of the proposed one, that it matches the `PLATFORM` expression of `.github/workflows/verify.yml` and the naming of `test-ci.process-table.test.ts`.
- **Source file**: `scripts/lib/test-ci.ts` and `scripts/lib/test-ci.process.ts`.
- **Specs**: `scripts/lib/test-ci.process.test.ts` (new).
- **Documentation**: the diff changes no documentation page and no generated copy.
- **API surface**: `scripts/lib/test-ci.ts` re-exports the symbols it exported before; the `PsRow` type, private until now, is exported as well.

## Rollback
N/A — this record changes no code. The code change is carried by PR #3327.
