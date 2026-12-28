---
type: plan
summary: "fix(merge-risk): a change to a local action under .github/actions is not held for the owner"
status: archived
outcome: implemented
review_trigger: "on issue-close #3346"
created: 2026-12-25
last_updated: 2026-12-25
issue: "#3346"
track: skip
route: {"task_type":"bugfix","plan_mode":"skip","security_review_required":false}
---

# Plan - Issue #3346

## Objective
Issue #3346 needs no implementation plan: its route is `plan_mode: skip` (`task_type: bugfix`), and it asks for the low-risk merge gate's `github-workflows` rule to also hold a change to a local action under `.github/actions/`, to name both directories in the hold comment and in `merge-risk.md`, and to add a case to `merge-risk.test.ts`.

## Touch-Paths
N/A — skip track makes no code changes.

## Why-no-plan
This record was written after the implementation; it is not a plan that preceded the code.

- **Implementation**: PR #3347, branch `claude/issue-3346`, head `0a003301e5f0b022056be23ccf3da16bf2005268`. This lane wrote the code.
- **What it does**: the `github-workflows` rule now matches paths under `.github/workflows/` or `.github/actions/`, with a comment giving the reason (a workflow runs the steps of a local action with its own token and gates); its hold label becomes `.github/workflows or .github/actions`.
- **Source files**: `scripts/lib/merge-gate/merge-risk.ts`, `src/references/merge-risk.md`.
- **Specs**: `scripts/lib/merge-gate/merge-risk.test.ts` gains two cases, a modified `.github/actions/green-tree/action.yml` and a deleted `.github/actions/green-tree/check.sh`, both expected as `github-workflows`; the golden trace `e2e/scenarios/capacity-and-merge-risk/golden/trace.json` takes the new hold label.
- **Documentation**: the `github-workflows` row of `src/references/merge-risk.md` now lists `.github/actions/**`.
- **Behavior surface**: a pull request that changes a file under `.github/actions/` now matches the `github-workflows` hold category.

## Rollback
N/A — this record changes no code. The code change is carried by PR #3347.
