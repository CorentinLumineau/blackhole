---
type: plan
summary: "fix(ci): the script that lets green-tree skip post-merge checks is not held by the merge gate"
status: archived
outcome: implemented
review_trigger: "on issue-close #3356"
created: 2026-12-25
last_updated: 2026-12-28
issue: "#3356"
track: skip
route: {"task_type":"bugfix","plan_mode":"skip","security_review_required":true}
---

# Plan - Issue #3356

## Objective
Issue #3356 needs no implementation plan: its route is `plan_mode: skip` (`task_type: bugfix`), and it asks for `green-tree-pr-check.sh`, whose `hit` output decides whether post-merge checks are skipped, to move into `.github/actions/green-tree/` and be called through `$GITHUB_ACTION_PATH`, so that the existing merge-risk rule holds a change to it, with no new rule and no config entry.

## Touch-Paths
N/A — skip track makes no code changes.

## Why-no-plan
This record was written after the implementation, during the review; it is not a plan that preceded the code.

- **Implementation**: PR #3365, branch `antigravity/issue-3356`, last code commit `dfd13accd22b81ba25aeecd344e924bf9f1a5053`. Another campaign lane wrote the code; the reviewing lane added that last commit, which changes specs only.
- **What it does**: `green-tree-pr-check.sh` moves from `scripts/` to `.github/actions/green-tree/` with its content unchanged, and `action.yml` calls it as `bash "$GITHUB_ACTION_PATH/green-tree-pr-check.sh"`.
- **Source files**: `.github/actions/green-tree/action.yml`, `.github/actions/green-tree/green-tree-pr-check.sh`.
- **Specs**: `scripts/green-tree-pr-check.test.ts` runs the script at its new path, expects the `$GITHUB_ACTION_PATH` call in `action.yml`, and gains a case that `classifyMergeRisk` holds a change to the script as `github-workflows`; the platform-code test in `scripts/verify.plugin-validate-ci.test.ts` now reads `.github/actions/` as well as `scripts/`.
- **Security review**: the route asks for one, because this script decides whether post-merge checks run and the old path passed the merge gate without the owner. It is part of the recorded review.
- **Open acceptance criterion**: the issue asks for the log line of a push run on `main` that finds the merged pull request's green check run. The PR states that it cannot be observed before the merge.

## Rollback
N/A — this record changes no code. The code change is carried by PR #3365.
