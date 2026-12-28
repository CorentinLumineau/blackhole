---
type: plan
summary: "[Kaizen] findVcodeNamespaceDrift captures trailing cell padding, bypassing retired-ID check and falsely failing padded Markdown tables"
status: archived
outcome: implemented
review_trigger: "on issue-close #3871"
created: 2026-12-28
last_updated: 2026-12-28
issue: "#3871"
track: skip
route: {"task_type":"bugfix","plan_mode":"skip","security_review_required":true}
---

# Plan - Issue #3871

## Objective
Issue #3871 needs no implementation plan: its route is `plan_mode: skip` (`task_type: bugfix`). It asks for: [Kaizen] findVcodeNamespaceDrift captures trailing cell padding, bypassing retired-ID check and falsely failing padded Markdown tables.

## Touch-Paths
N/A — skip track makes no code changes.

## Why-no-plan
This record was written after the implementation, during the review; it is not a plan that preceded the code.

- **Implementation**: PR #3882, branch `antigravity/issue-3871`, head `2c6ae57dac32cdd183c8067de407ec86d09f0689`. Another campaign lane wrote the code.
- **What it does**: The pull request changes how findVcodeNamespaceDrift reads the first cell of each Markdown table row in the V-code table: it captures everything between the first two pipes and trims it. Column-padded, tab-padded and unpadded ids are now compared correctly, so a retired id is detected and a padded replacement id is no longer reported as missing. It also adds regression tests for those cases.
- **Source files**: `scripts/checks/ground-truth.check.ts`.
- **Specs**: `scripts/verify.ground-truth.test.ts`. The two added tests cover detection of a retired id in a column-padded cell, and acceptance of padded and unpadded replacement ids without false positives.
- **Documentation**: the diff changes no documentation page.

## Rollback
N/A — this record changes no code. The code change is carried by PR #3882.
