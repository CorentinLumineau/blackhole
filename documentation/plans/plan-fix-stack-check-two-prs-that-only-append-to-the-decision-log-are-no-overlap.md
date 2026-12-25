---
type: plan
summary: "Pull requests that only append rows to the decision log do not overlap"
status: archived
outcome: implemented
review_trigger: "on issue-close #3197"
created: 2026-12-25
last_updated: 2026-12-25
issue: "#3197"
track: quick
supersedes_adr: null
---

# Plan - Issue #3197

## Objective
Parallel pull requests are not stacked because both add rows to the decision log.

## Touch-Paths
- `scripts/lib/stack-overlap.ts`, `scripts/lib/stack-overlap.test.ts`
- `scripts/lib/open-pr-snapshot.ts`, `scripts/lib/open-pr-snapshot.test.ts` (the base revision of each pull request)
- `scripts/stack-check.ts`, `scripts/stack-check.test.ts`, `scripts/stack-parent.ts` (they pass it on)
- `src/references/merge-conflict-protocol.md`, `src/references/queue-dag.md`
- `documentation/decisions/ADR-055-regenerated-files-exempt-from-stack-overlap.md` (the amendment)
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
ADR-055 gets an amendment. `merge-conflict-protocol.md` says how two such appends are merged: rows in id order, and the later date. `queue-dag.md` says that a new date is no edit.

## Root cause
The exemption for append-only files lists one file and asks for no removed line at all. The writer of the decision log replaces its `last_updated:` date on the first append of a day, so adding the file to the list is not enough.

- **Chosen**: add the file, and accept the date line as the only line that may be replaced.
- **Rejected**: treat the log as a regenerated file. Nothing regenerates it, so an edited row would be lost without a message.
- **Harder alternative**: one file per decision, so rows never conflict. It changes the format, the writer and the readers of the log.

## Task Breakdown
- [x] **Specs first**: appends on the same day, with one new date and with two; an edited row, a removed row, a removed row with a new date, another value on the date line; a source conflict next to rows; the parent choice at dispatch. — **AC**: the append cases fail before the change.
- [x] **Change**: the constant and the date rule in `addsLinesSince`. — **AC**: every edit, removal and rotation is still an overlap.
- [x] **Own base**: measure each pull request against its own base branch too, and against every merge base of the pair. — **AC**: a row that landed after the older pull request forked, then edited or removed by the younger one, is an overlap.
- [x] **Text**: the two references and the ADR amendment. — **AC**: following the merge text leaves the log in id order.
