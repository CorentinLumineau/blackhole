---
type: plan
summary: "Plan: decision journal breaks same-day ties on numeric owner index, not id text (issue 2074)"
status: archived
outcome: implemented
review_trigger: "on issue-close #2074"
created: 2026-12-08
last_updated: 2026-12-08
---

# Plan - Issue #2074

## Objective
`buildDecisionJournal` breaks same-`at` ties on the id as text, so same-day owner decisions list oldest first and `#10` sorts before `#2`. Break the tie on the numeric `decisions[N]` source index descending for owner rows, then drop the duplicate re-sort in `toDecisionRows`, making the journal the single ordering source. Root cause: the journal's tiebreak (`scripts/lib/decision-journal.ts:298`) compares ids lexicographically and ignores that owner ids are file positions of an append-only file. Pareto: gain 4, effort 2, priority 36 (>= 30).

Base note: `scripts/lib/campaign-status/decision-rows.ts` and its test arrived with PR #2072 (`61fb762fa` on `origin/main`); the checkout at `plan_base_commit` predates it. The implementer works from the current `origin/main`.

## Touch-Paths
- `scripts/lib/decision-journal.ts`
- `scripts/lib/decision-journal.test.ts`
- `scripts/lib/campaign-status/decision-rows.ts`
- `scripts/lib/campaign-status/decision-rows.test.ts`

## Documentation Impact
None — internal ordering fix; no public doc names the tiebreak (implementer re-greps `documentation/` for "ties broken" before finishing).

## Task Steps
1. In `decision-journal.ts`, move the owner-index helper (`ownerIndex` in `decision-rows.ts`: owner-decisions store plus the `^decisions\[(\d+)\]$` locator regex, -1 otherwise) next to the journal's sort and export it. Reuse the file's existing `DECISIONS_FILE` constant (line 131) instead of the `'owner-decisions.json'` literal (`V-DRY-01`, `V-INT-02`).
2. Replace the final sort (line 298) with: `at` descending, then `ownerIndex` descending, then id ascending (id keeps the existing deterministic order for non-owner rows; the existing test "is newest first, ties broken by id" must still pass).
3. In `decision-rows.ts`, delete its local `ownerIndex` and the sort in `toDecisionRows`; map `journal.records` directly and fix the doc comment (journal is now the ordering source).
4. Tests, written first (`V-TEST-01/02`): in `decision-journal.test.ts` add a fixture with same-day owner rows at `decisions[2]`, `[9]`, `[10]` and assert `buildDecisionJournal` returns `#10, #9, #2`. In `decision-rows.test.ts` the "same-day owner rows" test fed `[2, 10, 9]` and relied on the removed sort: change it to feed journal order `[10, 9, 2]` and assert order is preserved; the other `toDecisionRows` tests must pass unchanged. [Data-structure orientation: the owner id/locator axis is read from the production site `scripts/lib/decision-journal.ts:131` (`locator: decisions[${i}]`, `id: owner:<id>` or `${DECISIONS_FILE}#${i}`).]

## Acceptance Criteria
- **AC**: `bun test scripts/lib/decision-journal.test.ts` contains a test asserting same-day owner records #2, #9, #10 come back as `#10, #9, #2`; it fails before the fix and passes after.
- **AC**: `grep -n "sort" scripts/lib/campaign-status/decision-rows.ts` returns no match for a record sort inside `toDecisionRows` (scope: that file only; no exemptions), and `bun test scripts/lib/campaign-status/decision-rows.test.ts` passes.
- **AC**: the `scripts/decision-journal.ts` CLI output (same code path) is unchanged for non-owner rows; existing `decision-journal.test.ts` tests pass.
- **AC**: lint/typecheck on the four touched files clean; verification via CI per `ci-first-verification` (one focused spec locally at most).

## Sprint Contract
Four files, one concern, one PR; `Closes #2074`.
