---
type: plan
summary: "refactor(argv-flags): extract the repeated valueless/empty flag shape check into scripts/lib/argv-flags.ts"
status: archived
outcome: implemented
review_trigger: "on issue-close #3726"
created: 2026-12-28
last_updated: 2026-12-28
issue: "#3726"
track: skip
route: {"task_type":"refactor","plan_mode":"skip","security_review_required":false}
---

# Plan - Issue #3726

## Objective
Issue #3726 needs no implementation plan: its route is `plan_mode: skip` (`task_type: refactor`). It asks for: refactor(argv-flags): extract the repeated valueless/empty flag shape check into scripts/lib/argv-flags.ts.

## Touch-Paths
N/A — skip track makes no code changes.

## Why-no-plan
This record was written after the implementation, during the review; it is not a plan that preceded the code.

- **Implementation**: PR #3868, branch `antigravity/issue-3726`, head `ac56ff2c4ce2e814374ac997742e0fbf5a037b77`. Another campaign lane wrote the code.
- **What it does**: The pull request adds validateFlagShape to scripts/lib/argv-flags.ts and makes record-ruling, record-ci-fix, release-trailers, prior-verdict and pr-update-branch call it instead of their own argv loops, with the generated copies rebuilt. prior-verdict and pr-update-branch now also reject an empty or valueless occurrence of a flag that a later occurrence used to override. prior-verdict reports the helper's wording for bare or empty flags, and exit codes are unchanged.
- **Source files**: `scripts/lib/argv-flags.ts`, `scripts/pr-update-branch.ts`, `scripts/prior-verdict.ts`, `scripts/record-ci-fix.ts`, `scripts/record-ruling.ts`, `scripts/release-trailers.ts`.
- **Specs**: `scripts/lib/argv-flags.test.ts`. The added tests cover validateFlagShape on clean argv, each rejection class (valueless, empty, whitespace, shadowed, switch given a value, positional, short, bare '--', unknown) and the custom unexpected-argument prefix.
- **Documentation**: the diff changes no documentation page. The diff also carries 18 generated plugin copies.

## Rollback
N/A — this record changes no code. The code change is carried by PR #3868.
