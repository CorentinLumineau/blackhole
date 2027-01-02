---
type: plan
summary: "Apply headChecks (withoutCancelledDuplicates + cancelled_clears_on_later_skip) to GitHub checks in land.ts Gate 8 (issue 4163)"
status: current
review_trigger: "on issue-close #4163"
created: 2027-01-02
last_updated: 2027-01-02
issue: "#4163"
---

# Plan: Deduplicate cancelled checks in `land.ts` Gate 8

Issue #4163. `scripts/land.ts` wired `readChecks: () => deps.adapter.prChecks(opts.pr)` directly into Gate 8 (`ci`), bypassing `withoutCancelledDuplicates` and `merge_ready.cancelled_clears_on_later_skip` on GitHub.

## Approach

1. Add an injectable `listWorkflowRuns` hook to `LandDeps` in `scripts/land.ts` (defaulting to `listWorkflowRunsForShaAsync(repo, sha)` on GitHub, `null` on other forges) and export `defaultLandDeps` for wiring checks without network I/O.
2. In `runLand`, keep `deps.adapter.prChecks(opts.pr)` (preserving legacy commit statuses and non-GitHub forges) and, on GitHub when any check has `conclusion === 'CANCELLED'`, read `merge_ready` config inside `readChecks`, fetch workflow runs for `head` (failing closed on read error), and pass checks through `headChecks` (`scripts/lib/merge-gate/ci-verdict.ts`) with `gateWorkflows`, `requiredChecks`, and `clearsOnLaterSkip`.
3. Leave `scripts/lib/land/gates-forge.ts` untouched (scoped to sibling issue #4164).
4. Add falsifiable regression tests in `scripts/land.test.ts` covering cancelled duplicate suites + unexpanded matrix placeholders + head SHA check, `cancelled_clears_on_later_skip`, protected required checks and owner-gate workflows, `listWorkflowRuns` error fail-closed behavior, producer-less failing commit statuses, `defaultLandDeps` GitHub vs non-GitHub wiring, un-superseded cancelled/failed checks, malformed `merge_ready` config, and non-GitHub forges.
