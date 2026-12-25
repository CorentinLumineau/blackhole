---
type: plan
summary: "The read of all comments of an issue throws after 50 pages"
status: archived
outcome: implemented
review_trigger: "on issue-close #3227"
created: 2026-12-25
last_updated: 2026-12-25
issue: "#3227"
track: quick
supersedes_adr: null
---

# Plan - Issue #3227

## Objective
Reading the comments of a GitHub issue stops with an error after 50 pages instead of running without a limit.

## Touch-Paths
- `scripts/lib/forge-adapter/github-rest.ts`
- `scripts/lib/forge-adapter/github.ts`
- `scripts/lib/forge-adapter/github.test.ts`
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
None: no documented behaviour changes.

## Root cause
`issueComments` asks for a list without a limit, and the reader has no page cap. The GitLab adapter has one, 50 pages, and throws.

- **Chosen**: `listAllPagedAsync`, the counterpart of `readAllRows` in `gitlab.ts`: whole list or error, never a part, as `ForgeAdapter.issueComments` promises.
- **Rejected**: a default cap in `listPagedAsync`, as the issue proposes. Its other callers pass a limit, and the read ends there or at the end of the list. The issues list also holds pull requests, so a large repository can need more than 50 pages for a valid limit; an error would break its sync.

## Task Breakdown
- [ ] **Change and spec**. — **AC**: a list that never ends throws after 50 requests; 101 comments are still read whole; the reads with a limit are unchanged.
