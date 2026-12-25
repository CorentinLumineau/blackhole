---
type: plan
summary: "The read of closed issues stops after 50 pages"
status: archived
outcome: implemented
review_trigger: "on issue-close #3226"
created: 2026-12-25
last_updated: 2026-12-25
issue: "#3226"
track: quick
supersedes_adr: null
---

# Plan - Issue #3226

## Objective
`confirmClosedIssues` reads at most 50 pages. What it did not confirm by then stays unconfirmed, and the report says why.

## Touch-Paths
- `scripts/lib/doc-lifecycle-apply.ts`
- `scripts/lib/doc-lifecycle-apply.test.ts`
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
None: the only text that changes is the reason in the report.

## Root cause
The loop ends when every wanted issue was seen. One that is open on the forge, moved or deleted is never seen, so the whole history is read each time.

- **Chosen**: a page cap, 50 as for GitLab lists. Unconfirmed is the safe answer: the document stays `current` and is listed.
- **Chosen**: ask for the list by last change. An issue that closed since the last run is then on the first pages, however old it is.
- **Rejected**: throw at the cap, as lists do that callers read as complete. This caller already handles a missing issue, and a throw would drop what was confirmed.
- **Rejected**: stop below the lowest wanted number. That needs the list in creation order, where an old issue that just closed lies past the cap.
- **Harder alternative**: read each wanted issue by its number. It is exact, but the first run on a repository with hundreds of such documents would send one request for each.
- **Accepted**: in a repository with more than 5000 closed issues and pull requests, an issue that did not change for that long is not confirmed any more. The report names it. A row that changes during the read can be missed; the next run finds it.

## Task Breakdown
- [ ] **Change and spec**. — **AC**: with a wanted issue that is never listed, reading stops at the cap, and what was seen before it is still confirmed; the default cap and the reason in the report have a spec.
