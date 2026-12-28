---
type: plan
summary: "[Kaizen] new-file-test-pairing.check.ts treats non-.ts files as source files, causing false positives and inflating the 2-pair threshold"
status: archived
outcome: implemented
review_trigger: "on issue-close #3875"
created: 2026-12-28
last_updated: 2026-12-28
issue: "#3875"
track: skip
route: {"task_type":"bugfix","plan_mode":"skip","security_review_required":true}
---

# Plan - Issue #3875

## Objective
Issue #3875 needs no implementation plan: its route is `plan_mode: skip` (`task_type: bugfix`). It asks for: [Kaizen] new-file-test-pairing.check.ts treats non-.ts files as source files, causing false positives and inflating the 2-pair threshold.

## Touch-Paths
N/A — skip track makes no code changes.

## Why-no-plan
This record was written after the implementation, during the review; it is not a plan that preceded the code.

- **Implementation**: PR #3890, branch `antigravity/issue-3875`, head `92035e5b48784953cc1aaa07c727a52668d79165`. Another campaign lane wrote the code.
- **What it does**: The pull request adds a local isSourceFile predicate (ends in .ts, not .d.ts, not .test.ts) to the advisory new-file test-pairing detector, and uses it both when deriving a directory's test-pairing convention and when listing newly added files that lack a test. Files of any other extension, and .d.ts files, no longer count toward the two-pair threshold and are no longer reported as unpaired. Three generated copies of the script are updated to match, and tests are added for both functions.
- **Source files**: `scripts/checks/new-file-test-pairing.check.ts`.
- **Specs**: `scripts/verify.new-file-test-pairing.test.ts`. The added tests check that .json, .md, .sh and .d.ts siblings do not count toward the two-pair threshold, and that such newly added files are not reported while an unpaired .check.ts file added alongside them still is.
- **Documentation**: the diff changes no documentation page. The diff also carries 3 generated plugin copies.

## Rollback
N/A — this record changes no code. The code change is carried by PR #3890.
