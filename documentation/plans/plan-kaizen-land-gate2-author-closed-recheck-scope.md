---
type: plan
summary: "Scope land Gate 2 independent-recheck enforcement to pr_ref: null and folded-issue author-closed findings (issue #4162)"
status: current
review_trigger: "on file change"
created: 2027-01-02
last_updated: 2027-01-02
---

# Plan: Scope Gate 2 independent-recheck to landed issues

Issue #4162. `reviewGate` (`scripts/lib/land/gates-local.ts`) scopes `blockingRows` to both `f.pr_ref === pr.number` and `landedBy(all).includes(f.issue_ref)`, whereas `findAuthorClosedWithoutRecheck` (`scripts/lib/merge-gate/review-independence.ts`) only checked `f.pr_ref === prNumber`. Author-closed findings (`wrong`/`intentional`/`not-worth`) with `pr_ref: null` or belonging to a folded issue (`pr_ref: <prior PR>`) therefore cleared `blockingRows` and bypassed independent recheck.

## Changes

1. Extend `findAuthorClosedWithoutRecheck` in `scripts/lib/merge-gate/review-independence.ts` with an optional `issues: readonly number[] = []` parameter and match rows where `f.pr_ref === prNumber || (typeof f.issue_ref === 'number' && issues.includes(f.issue_ref))`.
2. Pass `landedBy(all)` from `reviewGate` in `scripts/lib/land/gates-local.ts` to `findAuthorClosedWithoutRecheck(findings, pr.number, reviewed, landed)`.
3. Add falsifiable unit tests in `scripts/lib/merge-gate/review-independence.test.ts` and `scripts/lib/land/gates-local.test.ts` covering `pr_ref: null`, folded issues (`folded_into`), independent-recheck clearance, and non-matching rows.
4. Rebuild compiled plugin mirrors (`bun run build`) and regenerate the documentation index (`bun run scripts/generate-doc-index.ts`).
