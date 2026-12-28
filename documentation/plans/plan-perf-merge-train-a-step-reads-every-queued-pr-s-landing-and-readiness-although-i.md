---
type: plan
summary: "perf(merge-train): a step reads every queued PR's landing and readiness although it merges at most one"
status: archived
outcome: implemented
review_trigger: "on issue-close #3238"
created: 2026-12-25
last_updated: 2026-12-28
issue: "#3238"
track: quick
route: {"task_type":"refactor","plan_mode":"quick","security_review_required":false}
---

# Plan - Issue #3238

## Objective
Issue #3238 asks for a `scripts/merge-train.ts` step to stop its landing and readiness reads at the queued PR it is bound to merge.

## Touch-Paths
- `scripts/merge-train.ts`
- `scripts/merge-train.test.ts`
- `e2e/scenarios/hygiene-deps-and-train/golden/trace.json`
- `src/references/merge-gate.md`

Plus all generated dist trees per `scripts/lib/build/targets.ts`.

## Record of the change
This record was written after the implementation, during the review; it is not a plan that preceded the code. The route (`plan_mode: quick`, `task_type: refactor`) was recorded then too.

- **Implementation**: PR #3239, branch `claude/merge-train-stop-at-chosen`, last code commit `56a825cf0ecb2279084b9dbcf6cc537d06f1324b`. Another session wrote the code; the reviewing lane fixed the PR's CI for issue #3325 (the `hygiene-deps-and-train` golden and the line budget of `merge-gate.md`).
- **What it does**: `step()` reconciles and classifies the queued PRs in order. Once one is `ready`, is not the retry of an expired block and the target branch lets it merge, later PRs get no landing and no readiness read: they are reported `waiting` (`not read: #N merges first`), `blocked` with their stored reason, or `stuck` when the last read found them stuck. Under a held target the whole queue is read. Target health is read at most once per step.
- **Source files**: `scripts/merge-train.ts`, `src/references/merge-gate.md`.
- **Specs**: `scripts/merge-train.test.ts`, `e2e/scenarios/hygiene-deps-and-train/golden/trace.json`.
- **Documentation**: `src/references/merge-gate.md` gains the bullet "Reads stop at the PR it merges" under the file-backed merge train and is tightened elsewhere; the diff also carries the rebuilt copies of the script and the page.
- **API surface**: the usage text of `merge-train.ts` changes, and PRs that are not read carry the `waiting` reason above or their stored `blocked` or `stuck` reason.

## Rollback
N/A — this record changes no code. The code change is carried by PR #3239.
