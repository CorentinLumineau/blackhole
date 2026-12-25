---
type: plan
summary: "The title of the issue a finding was found in does not resolve the finding"
status: archived
outcome: implemented
review_trigger: "on issue-close #3269"
created: 2026-12-25
last_updated: 2026-12-25
issue: "#3269"
track: quick
supersedes_adr: null
---

# Plan - Issue #3269

## Objective
Forge sync resolves a finding by an issue title only when the row names a `deferred_to_issue`. An open finding without one stays open and is parked as `manual-triage`.

## Touch-Paths
- `scripts/triage-deferred-findings.ts`
- `scripts/triage-deferred-findings.test.ts`
- `scripts/forge-sync.test.ts`
- `src/references/findings-ledger.md`
- `e2e/scenarios/merge-inputs/golden/outputs.json`
- `e2e/scenarios/merge-inputs/golden/trace.json`
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
- `src/references/findings-ledger.md`: for which rows the title match counts.

## Root cause
Two questions share one classifier. For a deferral it asks "did the issue that should fix this ship?", and a title that names the file is evidence. For an open row it reads `issue_ref`, the issue the finding was found in. Its title often names the file the pull request changes, which is where a review of that pull request finds defects. So the match says nothing about a fix.

- **Chosen**: an open row without a deferral never reaches the classifier. It is parked, and `phase-loop.md` § Ledger cleanup on merge gives parked rows an end state after a look at the code.
- **Rejected**: match only the V-code in the title. The title of an issue about a V-code is the place where a review finds more of that V-code.
- **Rejected**: exclude only rows that a review raised (`pr_ref` set). A hunt or audit row has the same `issue_ref` meaning.
- **Harder alternative**: read the merged diff and resolve a row when its lines changed. A changed line is no proof of a fix either, and it needs the forge in a pass that must run offline.
- **Accepted**: this replaces an acceptance criterion of #2262 ("a title match becomes resolved") for open rows. Each such row now costs one look in the parked batch.

## Task Breakdown
- [ ] **Change, specs and reference**. — **AC**: an open row whose closed `issue_ref` has a title with its file or V-code is parked and stays parked on the next pass; rows with a `deferred_to_issue` keep their outcome; a replay on the live ledger changes only rows without one.
