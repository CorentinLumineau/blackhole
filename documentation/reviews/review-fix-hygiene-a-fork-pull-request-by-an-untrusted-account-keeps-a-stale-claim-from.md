---
type: review
summary: "Review artifact for issue #3920 (LGTM)"
status: current
review_trigger: "on file change"
created: 2026-12-29
last_updated: 2026-12-29
issue: 3920
---

# Review: `antigravity/issue-3920` (09582db)

**Verdict: LGTM** — 0 BLOCK, 3 WARN at merge-readiness.

Diff: PR #3966, branch `antigravity/issue-3920`.

## Quality gates — campaign review aggregate

| Gate | Result |
|---|---|
| Findings ledger | 3 BLOCK/WARN row(s) for issue #3920 |

## Findings

| # | file:line | V-code | Severity | Finding |
|---|---|---|---|---|
| 1 | `scripts/lib/backlog-hygiene.ts:237` | V-DRY-02 | **WARN** | `withForkPrAuthors` is a third copy of one shape: filter the rows to judge, call `withAssociations`, map by number, merge back. The others are `withNewAuthors` directly above it and the `known` closure in `scripts/forge-sync.ts`. A small shared helper taking the predicate and `onUnread` would replace the two in this file, and could serve forge sync too. |
| 2 | `scripts/lib/backlog-hygiene.ts:240` | V-DRY-02 | **WARN** | `withForkPrAuthors` is still a third copy of one shape: filter the rows, call `withAssociations`, map by number, merge back. The other two are `withNewAuthors` (same file, line 233) and `known` in `scripts/forge-sync.ts` (line 89). The fix commits leave it as it was; one shared helper can be a follow-up, since the plan keeps `scripts/lib/author-trust.ts` unchanged. |
| 3 | `scripts/lib/claim-release.ts:60` | V-PARETO-02 | **WARN** | Same defect in a sibling outside this diff: `releaseClaimLabels` (stop and drain release) keeps a claim label for any open PR that `prLinksIssue` matches, outside fork PRs included, whether by closing keyword, `Part of`/`Refs` line or branch number. Filtering with `isOutsidePr` and the campaign's `trusted_authors` there would close the gap. Does not block this pull request. |
