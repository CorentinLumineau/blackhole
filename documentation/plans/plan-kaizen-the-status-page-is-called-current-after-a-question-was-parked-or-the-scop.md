---
type: plan
summary: "The status page is stale when a parked question, the config or the checkpoint is newer than it"
status: archived
outcome: implemented
review_trigger: "on issue-close #3172"
created: 2026-12-24
last_updated: 2026-12-24
issue: "#3172"
track: quick
supersedes_adr: null
---

# Plan - Issue #3172

## Objective
The turn-end check calls the page stale when any recorded fact it shows is newer than the last refresh.

## Touch-Paths
- `scripts/lib/campaign-status/stale-check.ts`
- `scripts/lib/campaign-status/stale-check.test.ts`
- `src/references/status-page.md`
- `documentation/reference/decision-log.md` (the decision records)
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
`status-page.md` § Refresh procedure, step 3, which lists the files.

## Root cause
`STATE_FILES` was written as the three files the first version compared. The page also reads the parked decisions, the config and the checkpoint, and nothing says why they are missing. `campaign-record.ts park` and `scope` write only one of those, so the check sees no change.

- **Chosen**: add `pending-decisions.json`, `config.json` and `campaign-checkpoint.md` to the list.
- **Rejected**: also add `run-context.json` and `pace-log.jsonl`. The page reads them, but they describe the session and its usage, not a fact the owner or the orchestrator recorded, and the usage row changes without any write.
- **Rejected**: compare the content of the page's data instead of write times. It needs a full build of the page for each check, and the issue is a missing file name.

The turn-end order stays valid: the checkpoint is written before the refresh (`checkpoint-protocol.md`, steps 3 and 5), so a normal turn ends current.

## Task Breakdown
- [ ] **Spec first**: each of the three files, newer than the record, makes the page stale and is named. — **AC**: fails on the current list.
- [ ] **List and text**: the three names in `STATE_FILES` and in `status-page.md`. — **AC**: the specs pass, a missing file is ignored, and parking a question after a refresh gives exit 1.
