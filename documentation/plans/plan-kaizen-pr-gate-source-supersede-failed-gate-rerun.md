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

Fix `scripts/lib/merge-gate/pr-gate-source.ts` so a newer passing or in-progress re-run of a gate workflow from the same proved producer supersedes an earlier failed gate run on the same head SHA, matching `ciVerdict` and `failedNonGate`:
- In `readGateSource`, fetch `listWorkflowRunsForSha` whenever any completed gate check did not pass (`c.status === 'COMPLETED' && !CHECK_PASSING.has(c.conclusion ?? '') && isGate(c.name)`), rather than only when `c.conclusion === 'CANCELLED'`.
- In `normalizeGateSource` (check-runs primary path), apply `withoutSupersededRuns` after `withoutCancelledDuplicates` before calling `gateFromChecks`.
- In `gateChecksFromRuns` (HTTP 403 workflow-runs fallback), apply `withoutSupersededRuns` to the mapped gate checks before calling `gateFromChecks`.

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
