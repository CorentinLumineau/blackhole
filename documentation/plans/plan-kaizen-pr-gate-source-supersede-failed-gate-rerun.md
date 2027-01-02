---
type: plan
summary: "[Kaizen] Re-run passing gate workflow fails to supersede earlier failed gate run in pr-gate-source"
status: archived
outcome: implemented
review_trigger: "on issue-close #4019"
created: 2026-12-29
last_updated: 2026-12-29
issue: "#4019"
track: quick
supersedes_adr: null
related: []
adopted_pr: null
---

# Plan #4019 — Supersede Earlier Failed Gate Runs on Re-Run in `pr-gate-source`

## Objective

Fix `scripts/lib/merge-gate/pr-gate-source.ts` so a newer passing or in-progress re-run of a gate workflow from the same proved producer supersedes an earlier failed gate run on the same head SHA, while keeping uncovered `CANCELLED` checks and skipped-job gate runs fail-closed:
- In `readGateSource`, fetch `listWorkflowRunsForSha` whenever any completed gate check did not pass (`c.status === 'COMPLETED' && !CHECK_PASSING.has(c.conclusion ?? '') && isGate(c.name)`), rather than only when `c.conclusion === 'CANCELLED'`.
- In `normalizeGateSource` (check-runs primary path), apply `withoutSupersededNonCancelled` (a thin wrapper over `withoutSupersededRuns` that preserves uncovered `CANCELLED` checks) after `withoutCancelledDuplicates` before calling `gateFromChecks`.
- In `readFallbackJobs` (HTTP 403 workflow-runs fallback), fetch jobs for all runs of a gate workflow whenever any run of that workflow is cancelled or completed non-passing (`isCancelled(r) || isNonPassingCompleted(r)`), rather than only when cancelled.
- In `gateChecksFromRuns` (HTTP 403 workflow-runs fallback), reflect fetched jobs on passing runs via `effectiveRun` (downgrading runs with empty, pending, failed, or skipped jobs so they cannot report `success` or lend their jobs to supersede earlier failures), and verify job-level supersession for non-cancelled failed runs via `withoutSupersededRuns` on mapped per-job checks — covering both failed and skipped jobs of the failed run (plus `hasExecutedJobs` for failed runs that recorded no non-passing job, e.g. `startup_failure`), while preserving `isCoveredCancelled` for cancelled runs and failing closed whenever jobs are unreadable, truncated, skipped, or from a different/unproved producer.
- In `worstRun`, prefer non-skipped completed failures over `skipped` runs so mixed failure + skipped lists resolve deterministically regardless of ordering.

## Touch-Paths

- `scripts/lib/merge-gate/pr-gate-source.ts`
- `scripts/lib/merge-gate/pr-gate-source.test.ts`
- `scripts/lib/merge-gate/pr-readiness.test.ts`
- `documentation/plans/plan-kaizen-pr-gate-source-supersede-failed-gate-rerun.md`
- `documentation/INDEX.md`
- Generated dist copies rebuilt via `bun run build` (`.cursor/scripts/`, `plugins/blackhole/scripts/`, `plugins/blackhole-claude/scripts/`)

## Documentation Impact

- `docs_governance.enabled` is `true`; stages this plan and carries it into `documentation/plans/` and `documentation/INDEX.md`.

## Verification

- `bun test scripts/lib/merge-gate/pr-gate-source.test.ts scripts/lib/merge-gate/pr-readiness.test.ts scripts/lib/merge-gate/ci-verdict.test.ts scripts/lib/merge-gate/check-dedup.test.ts`
- `bun run typecheck`
- `bun run build`
- `bun run scripts/generate-doc-index.ts --check`
