---
type: plan
summary: "A release cut whose push is refused because main moved ends as superseded instead of failing"
status: archived
outcome: implemented
review_trigger: "on issue-close #3284"
created: 2026-12-25
last_updated: 2026-12-25
issue: "#3284"
track: quick
supersedes_adr: null
---

# Plan - Issue #3284

## Objective
When a merge lands on `main` while the release cadence cuts a release, the cut ends green as superseded and the next run cuts from the new tip. It no longer fails and no longer opens a "cut is failing" issue.

## Touch-Paths
- `scripts/release.ts`
- `scripts/release.test.ts`
- `scripts/release-cadence.ts`
- `scripts/release-cadence.test.ts`
- `scripts/release-cadence-recovery.test.ts`
- `documentation/runbooks/release-cadence.md`

## Documentation Impact
`documentation/runbooks/release-cadence.md`, section Failures: a push refused because `main` moved exits 0.

## Root cause
Run 51735649696 started on the tip, and a merge landed in the ten seconds between its check of the tip and its push. The atomic push was refused as not a fast-forward. `pushRelease` treats every refusal as a passing fault: it sent the same push twice more, which can never succeed on a moved `main`, and failed the job. ADR-063 (M2) already rules this case: nothing was created, so the run exits 0 as superseded and the next event evaluates again. The code never followed that ruling.

- **Chosen**: after a refused push, fetch `main` and compare. When the origin has commits that the release commit lacks, stop at once and end as superseded. Any other refusal is retried and fails as before.
- **Rejected**: reading "fetch first" or "non-fast-forward" from the message of git. The text depends on the language and the version of git.
- **Rejected**: cutting again from the new tip in the same run. The checks of the new tip have not run yet, and ADR-063 rules that the next run does it.

## Task Breakdown
- [ ] **Change and specs**. — **AC**: a push refused while the origin has newer commits is sent once, deletes the local tag, reports no tag and exits 0, for a new cut and for a resumed one; a refusal on an unchanged `main`, or when the fetch fails, is still retried twice and exits 1.
