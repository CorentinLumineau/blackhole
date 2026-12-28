---
type: plan
summary: "[Kaizen] consumer-promote-review.sh: relative --ledger/--out-dir paths break or write into plugin dir after --cwd shift"
status: archived
outcome: implemented
review_trigger: "on issue-close #3893"
created: 2026-12-28
last_updated: 2026-12-28
issue: "#3893"
track: skip
route: {"task_type":"bugfix","plan_mode":"skip","security_review_required":true}
---

# Plan - Issue #3893

## Objective
Issue #3893 needs no implementation plan: its route is `plan_mode: skip` (`task_type: bugfix`). It asks for: [Kaizen] consumer-promote-review.sh: relative --ledger/--out-dir paths break or write into plugin dir after --cwd shift.

## Touch-Paths
N/A — skip track makes no code changes.

## Why-no-plan
This record was written after the implementation, during the review; it is not a plan that preceded the code.

- **Implementation**: PR #3913, branch `claude/issue-3893-scripts-batch`, head `362beba63f688d75cbb243cb5e7be046a0dbcb74`. Another campaign lane wrote the code.
- **What it does**: scripts/consumer-promote-review.sh records the caller's directory and rebases relative --ledger and --out-dir values onto it before running the promotion script inside the plugin directory. It accepts both the '--flag value' and the '--flag=value' forms. Empty values, POSIX absolute paths, drive-letter paths and UNC paths are passed on unchanged, and arguments after -- are not rewritten.
- **Source files**: `scripts/consumer-promote-review.sh`, `scripts/install-hook.sh`.
- **Specs**: `scripts/consumer-promote-review.test.ts`, `scripts/setup-git-hooks.test.ts`. The new scripts/consumer-promote-review.test.ts covers rebasing in both forms, absolute paths, spaces, the -- separator, missing and empty values, drive-letter and UNC paths, zero arguments and a missing plugin root.
- **Documentation**: the diff changes no documentation page.

## Rollback
N/A — this record changes no code. The code change is carried by PR #3913.
