---
type: plan
summary: "The forge sync removes a CI watch of an older commit, and the review manifest entry names declared_at"
status: archived
outcome: implemented
review_trigger: "on issue-close #3167"
created: 2026-12-24
last_updated: 2026-12-24
issue: "#3167"
track: quick
supersedes_adr: null
---

# Plan - Issue #3167

## Objective
A red CI verdict of an older commit never plans a `ci-fix`, also when the CI drain cannot read the pull request. The review promotion step describes a manifest entry that the script accepts.

## Touch-Paths
- `scripts/lib/forge-sync.ts`
- `scripts/lib/forge-sync.test.ts`
- `src/references/ci-pipeline.md`
- `src/references/gate-modules/11-promote-review-artifact.md`
- `scripts/lib/ci-watch.ts` (header comment, added in review)
- `documentation/decisions/ADR-146-async-ci-mode.md` (one sentence, added in review)
- `documentation/reference/decision-log.md` (the decision records)
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
`ci-pipeline.md` § Drain pass (what `unread` keeps) and the promotion module, both part of the issue.

## Root cause
`ci_watch` names the commit it was read on, but nothing compares that commit with the current head. Only the drain replaces the watch, so a drain that cannot read the pull request leaves the old verdict in place. The forge sync has read the new head by then.

- **Chosen**: `syncQueue` removes the watch where it already removes a `last_review` of an older head. Without a watch the plan gives `merge-gate`, which reads CI itself.
- **Rejected**: store the head in `pr_facts` and compare in `drainStep`. It is a second copy of a fact the sync already has, it changes the queue golden of every scenario with a pull request, and #3163 is changing that file.
- **Rejected**: let the drain clear the watch of a pull request it could not read. It does not know that the head moved, so a forge outage would drop good verdicts too.

## Task Breakdown
- [ ] **Sync**: remove a `ci_watch` whose `head` is not the head read for the entry's pull request. — **AC**: a moved head removes it and `drainStep` gives `merge-gate` for the approved entry; the same head keeps it; a pull request the sync did not read keeps it.
- [ ] **Texts**: the `unread` line of `ci-pipeline.md`, and `declared_at` in the promotion module. — **AC**: both match the code, and `bun run build` leaves the tree clean.
