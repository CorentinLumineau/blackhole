---
type: plan
summary: "[Kaizen] Prune ignored directories and avoid redundant monorepo re-traversal in scripts/detect-frontend.sh"
status: archived
outcome: implemented
review_trigger: "on issue-close #3302"
created: 2026-12-25
last_updated: 2026-12-25
issue: "#3302"
track: skip
route: {"task_type":"chore","plan_mode":"skip","security_review_required":false}
---

# Plan - Issue #3302

## Objective
Issue #3302 needs no implementation plan: its route is `plan_mode: skip` (`task_type: chore`), and it asks for `scripts/detect-frontend.sh` to prune ignored and vendored directories in its `find` calls and to stop traversing `apps`, `packages` and `services` twice.

## Touch-Paths
N/A — skip track makes no code changes.

## Why-no-plan
This record was written after the implementation, while the review was in progress; it is not a plan that preceded the code.

- **Implementation**: PR #3307, branch `antigravity/issue-3302`, head `7ed8d1c1ad821571f72f9503574dc58431d84c84`. Another campaign lane wrote the code.
- **What it does**: the UI file extension scan of `scripts/detect-frontend.sh` prunes `node_modules`, `.git`, `vendor`, `.venv`, `dist`, `build`, `.next`, `.nuxt`, `target` and `.turbo`. The root pass also prunes the top-level `./apps`, `./packages` and `./services`, and each of these that exists is then scanned once at depth 4.
- **Source file**: `scripts/detect-frontend.sh`.
- **Specs**: `scripts/detect-frontend.test.ts`.
- **Documentation**: the diff changes no documentation page; it also carries the rebuilt plugin copies of the script.
- **API surface**: the output lines of the detector do not change. UI files found only inside a pruned directory no longer make the extension scan answer `frontend=yes`, which the issue names as a false positive.

## Rollback
N/A — this record changes no code. The code change is carried by PR #3307.
