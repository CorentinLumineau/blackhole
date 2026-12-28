---
type: plan
summary: "[Kaizen] install-hook.sh: crashes with \"Not a directory\" in any linked git worktree"
status: archived
outcome: implemented
review_trigger: "on issue-close #3894"
created: 2026-12-28
last_updated: 2026-12-28
issue: "#3894"
track: skip
route: {"task_type":"bugfix","plan_mode":"skip","security_review_required":true}
---

# Plan - Issue #3894

## Objective
Issue #3894 needs no implementation plan: its route is `plan_mode: skip` (`task_type: bugfix`). It asks for: [Kaizen] install-hook.sh: crashes with "Not a directory" in any linked git worktree.

## Touch-Paths
N/A — skip track makes no code changes.

## Why-no-plan
This record was written after the implementation, during the review; it is not a plan that preceded the code.

- **Implementation**: PR #3913, branch `claude/issue-3893-scripts-batch`, head `362beba63f688d75cbb243cb5e7be046a0dbcb74`. Another campaign lane wrote the code.
- **What it does**: scripts/install-hook.sh writes the pre-commit hook into the hooks directory of the git common directory, so it works from a linked worktree. It compares core.hooksPath with that directory and creates the directory if it is absent. It refuses to install when its own root is not the top level of a git repository.
- **Source files**: `scripts/consumer-promote-review.sh`, `scripts/install-hook.sh`.
- **Specs**: `scripts/consumer-promote-review.test.ts`, `scripts/setup-git-hooks.test.ts`. scripts/setup-git-hooks.test.ts gains a linked-worktree spec for the unset, same-directory and other-directory core.hooksPath cases, and a spec showing that a copy without its own repository leaves the outer hook unchanged.
- **Documentation**: the diff changes no documentation page.

## Rollback
N/A — this record changes no code. The code change is carried by PR #3913.
