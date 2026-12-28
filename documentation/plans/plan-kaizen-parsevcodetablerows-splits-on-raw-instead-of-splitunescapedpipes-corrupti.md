---
type: plan
summary: "[Kaizen] parseVcodeTableRows splits on raw '|' instead of splitUnescapedPipes, corrupting severity and site when a rule contains '\\|'"
status: archived
outcome: implemented
review_trigger: "on issue-close #3848"
created: 2026-12-28
last_updated: 2026-12-28
issue: "#3848"
track: skip
route: {"task_type":"bugfix","plan_mode":"skip","security_review_required":true}
---

# Plan - Issue #3848

## Objective
Issue #3848 needs no implementation plan: its route is `plan_mode: skip` (`task_type: bugfix`). It asks for: [Kaizen] parseVcodeTableRows splits on raw '|' instead of splitUnescapedPipes, corrupting severity and site when a rule contains '\|'.

## Touch-Paths
N/A — skip track makes no code changes.

## Why-no-plan
This record was written after the implementation, during the review; it is not a plan that preceded the code.

- **Implementation**: PR #3859, branch `antigravity/issue-3848`, head `03f685a158a0d0e6f6038984cf81905c7de5b21d`. Another campaign lane wrote the code.
- **What it does**: parseVcodeTableRows now splits V-code table rows with splitUnescapedPipes and unescapes each cell, so an escaped pipe inside a cell stays in that cell instead of shifting severity and site. A row whose only delimiter between two cells is escaped now has too few cells and is skipped, where it was previously parsed. The header comment in staging-schema.check.ts is corrected, and the three generated copies of check-common.ts are rebuilt.
- **Source files**: `scripts/checks/staging-schema.check.ts`, `scripts/lib/check-common.ts`.
- **Specs**: `scripts/lib/check-common.test.ts`. Two added tests in check-common.test.ts cover escaped pipes in the Rule and Site cells, an even backslash run before a delimiter, and a row with too few cells that contains an escaped pipe.
- **Documentation**: the diff changes no documentation page. The diff also carries 3 generated plugin copies.

## Rollback
N/A — this record changes no code. The code change is carried by PR #3859.
