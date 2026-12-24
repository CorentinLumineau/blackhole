---
type: analysis
summary: "Improvement hunt report: coverage, wave 6"
status: current
review_trigger: "on release"
created: 2026-12-24
last_updated: 2026-12-24
kind: coverage
wave: 6
territory:
  bands_scanned: ["scripts/lib/merge-gate"]
  exhausted: false
---

## Findings

Each finding was checked by running the specs with the cited code changed, and by a direct call.

### F1: CONFIRMED: no spec covers the producer checks of the 403 fallback

- **file:line**: `scripts/lib/merge-gate/pr-readiness.ts:144`, `:147`
- **severity**: MEDIUM, gain 5, effort 2. Issue #3191
- **what a loss would do**: a cancelled gate run beside a success of another, or an unproved, producer would read as a passed gate. The code is correct today.

### F2: CONFIRMED: no spec covers the red stop inside the target walk-back

- **file:line**: `scripts/lib/merge-gate/merge-train.ts:207`
- **severity**: MEDIUM, gain 3, effort 1. Issue #3191, same pull request
- **what a loss would do**: a red check on a commit between the tip and the last judged commit would not hold the target branch. The code is correct today.

## Below the filing floor

- `scripts/lib/merge-gate/merge-batch.ts:99`: `settleBatch` merges a green batch without the check that the base moved when both SHA flags are left out; its specs expect that (gain 3, effort 2).
- `listWorkflowRunsForSha` reads the first 100 runs only, so the 403 fallback could miss a failed run beyond them (read, not run; gain 3, effort 3).

## Not read

`scripts/lib/{campaign-status,build,eval,improvement-loop,roadmap,slop-citation,e2e}`; `forge-adapter` and `worker-json` in part only. This was the last wave of the kind.
