---
type: plan
summary: "Split the e2e fake forge into state, argv, porcelain and route modules"
status: archived
review_trigger: "on issue-close #3369"
created: 2026-12-28
last_updated: 2026-12-28
issue: "#3369"
outcome: implemented
track: quick
route: {"task_type":"refactor","plan_mode":"quick","security_review_required":false}
---

# Plan - Issue #3369

## Objective
The end-to-end fake forge is split into modules of fewer than 300 lines with table-driven dispatch, and its behaviour stays the same.

## Touch-Paths
- `scripts/lib/e2e/fake-forge.ts`
- `scripts/lib/e2e/fake-forge-state.ts`
- `scripts/lib/e2e/fake-forge-argv.ts`
- `scripts/lib/e2e/fake-forge-porcelain.ts`
- `scripts/lib/e2e/fake-forge-routes.ts`
- `scripts/lib/e2e/fake-forge-pull-routes.ts`
- the test file beside each of the five new modules

## Record
This record was written after the implementation; it is not a plan that preceded the code.

- **Implementation**: PR #3382, branch `antigravity/issue-3369`, reviewed head `1d153840daf967afef1f577bee63033829f294e2`, which merges main into the branch.
- **What it does**: `fake-forge.ts` stays the public entry point and re-exports every type and function it had. The branch chains of `handle` and `porcelainForm` become lookup tables of routes and command handlers.
- **Merge with main**: the author fields main had added to the old file live in `fake-forge-state.ts`.

## Documentation Impact
None: the fake forge is test support, and no document describes its internals.

## Acceptance criteria and their tests

| criterion | test |
|---|---|
| Same behaviour for every scripted call | the existing `fake-forge` and `e2e-forge` specs, unchanged |
| Each new module is tested on its own | the five new spec files |
| No caller changes | typecheck; the diff touches no file outside `scripts/lib/e2e/` |

## Rollback
Revert the merge of PR #3382.
