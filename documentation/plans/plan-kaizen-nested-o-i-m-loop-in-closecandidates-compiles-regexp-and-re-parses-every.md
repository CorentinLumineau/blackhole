---
type: plan
summary: "closeCandidates reads each merged pull request once instead of once per open issue"
status: archived
outcome: implemented
review_trigger: "on issue-close #3225"
created: 2026-12-25
last_updated: 2026-12-25
issue: "#3225"
track: quick
supersedes_adr: null
---

# Plan - Issue #3225

## Objective
`closeCandidates` reads the text of each merged pull request once and gives the same result.

## Touch-Paths
- `scripts/lib/backlog-hygiene.ts`
- `scripts/lib/claim-release.ts`
- `scripts/lib/backlog-hygiene.test.ts`
- `scripts/release-claims.test.ts`
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
None: same output.

## Root cause
`prLinksIssue` answers for one pair, so the loop over open issues parses every merged pull request again for each of them. 300 issues and 500 pull requests take 3.9 s.

- **Chosen**: `linkedIssues(pr)` gives the numbers a pull request links, `prLinksIssue` asks that set, and `closeCandidates` builds one index from it plus the plain mentions. The rule for a link stays in one place. The same data takes 38 ms.
- **Rejected**: an index in `backlog-hygiene.ts` with its own patterns. The rule of `prLinksIssue` would exist twice.
- **Rejected**: the index for the other callers of `prLinksIssue`. They ask about the few issues of the own lane.

## Task Breakdown
- [ ] **Change and specs**. — **AC**: old and new code give the same result for the merged pull requests and issues of this repository; a number inside a longer one, a version, a leading zero and an open pull request are no link; each pull request is listed once, in the given order.
