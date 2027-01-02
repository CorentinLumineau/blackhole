---
type: plan
summary: "Apply withoutCancelledDuplicates and cancelled_clears_on_later_skip to GitHub checks in land.ts Gate 8 (issue 4163)"
status: current
review_trigger: "on file change"
created: 2027-01-02
last_updated: 2027-01-02
---

# Plan: Deduplicate cancelled checks in `land.ts` Gate 8

Issue #4163. `scripts/land.ts` wired `readChecks: () => deps.adapter.prChecks(opts.pr)` directly into Gate 8 (`ci`), bypassing `withoutCancelledDuplicates` and `merge_ready.cancelled_clears_on_later_skip` on GitHub.

## Approach

1. Add an injectable `listWorkflowRuns` hook to `LandDeps` in `scripts/land.ts` (defaulting to `listWorkflowRunsForShaAsync(repo, sha)` on GitHub, `null` on other forges).
2. In `runLand`, keep `deps.adapter.prChecks(opts.pr)` (preserving legacy commit statuses and non-GitHub forges) and, on GitHub when any check has `conclusion === 'CANCELLED'`, fetch workflow runs for `head` (failing closed on read error) and pass checks through `withoutCancelledDuplicates` with `gateCheck(gateWorkflows)`, `requiredChecksFromConfig(config)`, and `cancelledClearsOnLaterSkipFromConfig(config)`.
3. Leave `scripts/lib/land/gates-forge.ts` untouched (scoped to sibling issue #4164).
4. Add regression tests in `scripts/land.test.ts` covering cancelled duplicate suites + unexpanded matrix placeholders, `cancelled_clears_on_later_skip`, un-superseded cancelled/failed checks, and non-GitHub forges.
