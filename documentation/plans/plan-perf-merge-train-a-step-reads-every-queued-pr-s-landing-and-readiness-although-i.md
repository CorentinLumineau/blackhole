---
type: plan
summary: "perf(merge-train): a step reads every queued PR's landing and readiness although it merges at most one"
status: archived
outcome: implemented
review_trigger: "on issue-close #3238"
created: 2026-12-25
last_updated: 2026-12-25
issue: "#3238"
track: skip
route: {"task_type":"feature","plan_mode":"skip","security_review_required":false}
---

# Plan - Issue #3238

## Objective
Issue #3238 needs no implementation plan: its route is `plan_mode: skip` (`task_type: feature`), and it asks for a `scripts/merge-train.ts` step to stop its landing and readiness reads at the queued PR it is bound to merge.

## Touch-Paths
N/A — skip track makes no code changes.

## Why-no-plan
This record was written after the implementation, during the review; it is not a plan that preceded the code.

- **Implementation**: PR #3239, branch `claude/merge-train-stop-at-chosen`, head `5c62565db40b45932732b1db75076059be2b175e`. Another session wrote the code; this lane fixed the PR's CI for issue #3325 (the `hygiene-deps-and-train` golden and the line budget of `merge-gate.md`).
- **What it does**: `step()` reconciles and classifies the queued PRs in order. Once one is `ready`, is not the retry of an expired block and the target branch lets it merge, later PRs get no landing and no readiness read: they are reported `waiting` (`not read: #N merges first`), or `blocked` with their stored reason. Under a held target the whole queue is read. Target health is read at most once per step.
- **Source files**: `scripts/merge-train.ts`, `src/references/merge-gate.md`.
- **Specs**: `scripts/merge-train.test.ts`, `e2e/scenarios/hygiene-deps-and-train/golden/trace.json`.
- **Documentation**: `src/references/merge-gate.md` gains the bullet "Reads stop at the PR it merges" under the file-backed merge train and is tightened elsewhere; the diff also carries the rebuilt copies of the script and the page.
- **API surface**: the usage text of `merge-train.ts` changes, and PRs that are not read carry the `waiting` reason above or their stored `blocked` reason.

## Rollback
N/A — this record changes no code. The code change is carried by PR #3239.
