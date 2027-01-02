---
type: plan
summary: "Compute deduplicated union of pr.closes and queue-linked issues in computePrSizingEscapeRate (issue #4179)"
status: current
review_trigger: "on issue-close #4179"
created: 2027-01-02
last_updated: 2027-01-02
---

# Plan: Deduplicated closes union in computePrSizingEscapeRate

Issue #4179. `computePrSizingEscapeRate` (`scripts/lib/campaign-status/pr-sizing-escape.ts`) previously ignored queue-linked issue numbers whenever `pr.closes` was non-empty, dropping post-merge regressions filed against grouped sibling issues whose closing keyword was omitted from the PR body. It also did not deduplicate `pr.closes`, causing singleton PRs with duplicate closing references (e.g. `[11, 11]`) to be misclassified as grouped.

## Changes

1. Compute `closes` in `scripts/lib/campaign-status/pr-sizing-escape.ts` as `[...new Set([...(pr.closes ?? []), ...entries.map((x) => x.issueNum).filter((n): n is number => n !== null)])]`.
2. Add falsifiable unit tests in `scripts/lib/campaign-status/pr-sizing-escape.test.ts` covering post-merge `BLOCK` regressions on queue-linked sibling issues omitted from `pr.closes`, and singleton classification when `pr.closes` contains duplicate entries.
3. Rebuild compiled plugin mirrors (`bun run build`) and regenerate `documentation/INDEX.md` (`bun run scripts/generate-doc-index.ts --write`).
