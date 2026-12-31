---
type: plan
summary: "State-write guard refuses a write that adds a duplicate routing_decisions id; --check names an existing one and does not refuse"
status: archived
outcome: implemented
review_trigger: "on issue-close #4142"
created: 2026-12-31
last_updated: 2026-12-31
issue: "#4142"
track: quick
---

# Plan - Issue #4142

## Objective

The state-write guard refuses a write that adds a duplicate `routing_decisions[].id` to `findings-ledger.json`, and a ledger that already holds such a pair stays writable. `--check` names an existing pair on stderr.

## Root cause

`ledgerIdError` (`scripts/lib/state-write-guard.ts`) reads `findings` only. No rule reads `routing_decisions` ids.

## Decisions

1. **The duplicate rule of the finding ids also covers the routing ids**: an id held by more rows than in the live ledger is refused. The comparison with the live ledger is needed, because existing campaign ledgers already hold a routing id twice and a blanket refusal would stop every write to it.
2. **`--check` exits 0 and names the duplicate on stderr.** It has no live file to compare with, and it runs at every campaign bootstrap (`src/SKILL.md`, state validation), so a refusal would stop a campaign with an old pair until someone edits rows that are documented as append-only.
3. **Not added: the counter rule** (a new row must be below its counter) for routing rows. The issue does not ask for it, `planRecordRoute` always writes a counter above its new row, so the rule would catch nothing there, and it would refuse a merge that passes today when one side has no `routing_decisions` array and the counter of the other side lags.

## Touch-Paths

- `scripts/lib/state-write-guard.ts`
- `scripts/lib/state-write-guard.test.ts`
- `src/references/blackhole-state.md`

Plus all generated dist trees per `scripts/lib/build/targets.ts`.

PR #4008 changes `state-write-guard.ts` lines 35-43 and `blackhole-state.md` lines 16-22, 39-45 and 140-146. Keep the edits out of these ranges.

## Documentation Impact

`src/references/blackhole-state.md` § Write protocol: the "fails closed" list names the added duplicate id, and the `--check` paragraph says that an existing duplicate routing id is named and not refused.

## Task Breakdown

1. **Failing tests** in `scripts/lib/state-write-guard.test.ts`: an append that reuses a live routing id is refused and names `next_routing_id`; `R-1` beside `R-00001` is one id; a legacy pair stays writable; `--check` on a pair exits 0 and names the id on stderr; `--check` on a clean ledger prints nothing. **AC**: the first, second and fourth fail on the base.
2. **Guard**: count the rows per id for both arrays, with the array's own prefix removed. **AC**: the tests pass and no existing test of the file changes.
3. **Docs and build**: `src/references/blackhole-state.md`, then `bun run build`. **AC**: the generated copies are committed and `bun run verify --skip-build` passes.

## Risks

- A pair that is already in a ledger stays until someone renumbers it.
- A campaign with a local pair that its state branch does not hold has its state push refused until one row is renumbered. `repo-state-guard.ts fast-forward` keeps the local ledger in that case and says so in one line, so the incoming rows are missing from the local ledger. Renumbering does not bring them back: copy them from `HEAD` before the ledger is committed.
- `mergeLedgerRows` compares raw ids, so `R-1` on one side and `R-00001` on the other are both kept, and the guard now refuses that merge.

## Not deliverable here

The second criterion (note the pin bump that carries the fix) is a step in the consuming repository.
