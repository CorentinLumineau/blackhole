---
type: plan
summary: "[Kaizen] launch summary says a pinned floor waits for the line to rise while its verdict is STOP-CAMPAIGN"
status: archived
outcome: implemented
review_trigger: "on issue-close #3908"
created: 2026-12-28
last_updated: 2026-12-28
issue: "#3908"
track: quick
supersedes_adr: null
related: []
adopted_pr: null
---

# Plan - Issue #3908

## Objective
With a floor the owner pinned (`--mode catchup --floor <n>`), the Pacing row and the Budget row of the launch summary say what the gate does: the catchup stops at the pinned line and never waits for it to rise.

## Touch-Paths
- `scripts/lib/campaign-status/launch-budget-rows.ts`
- `scripts/lib/campaign-status/launch-budget-rows.test.ts`
- `scripts/lib/campaign-status/launch-summary.ts`
- `scripts/lib/campaign-status/launch-cli.ts`
- `scripts/campaign-status.test.ts`

The generated copies follow from `bun run build` and are committed with it.

## Critical Files
- `scripts/lib/campaign-status/launch-budget-rows.ts`

## Codebase Conventions
- The rows are pure: `launch-cli.ts` takes the readings and passes them in `CatchupInput`.
- `pinned` is optional and absent means a rising line, as in `CatchupBudgetInput` and `workersAtFloor`.
- "No room" is a gap under `MIN_FIT_GAP_PCT` (`scripts/lib/catchup.ts`). The rows use that constant, not a second number.
- Never edit a generated copy; edit `scripts/` and build.

## Database/API Schema Changes
None. Only two sentences of the printed summary change.

## Design Decisions
- **`pinned` goes in `CatchupInput`**, set in `readCatchup` from the same expression that marks the budget panel. `buildLaunchSummary` hands it to `budgetRow`.
- **Three Pacing sentences for a pinned floor.** Weekly room and five-hour room: spends the points, then stops at the pinned line. No weekly room: nothing fits under the pinned line, which never rises, so the catchup stops. Weekly room but no five-hour room: waits for the five-hour line only. The last one keeps the row true where the verdict is `PACE-WAIT`.
- **The Budget sentence follows the reading.** `STOP-CAMPAIGN` with usage below the line cannot say "at or past". It then says that no worker fits under the line, and names it pinned when it is. The rising line has the same case (no room before the weekly reset), so it gets the same sentence without the word.
- **Rejected: derive "pinned" from the overrides list.** It is display text; the flag already exists one call away.
- The texts for a rising line in the Pacing row do not change.

## Acceptance Criteria
- [ ] AC1: with a pinned floor the Pacing row says that the catchup stops at the pinned line - test: `scripts/lib/campaign-status/launch-budget-rows.test.ts::a pinned floor makes the Pacing row stop at the line, never wait for it to rise`
- [ ] AC2: the Budget row says that no worker fits under the pinned line when usage is still below it - test: `scripts/lib/campaign-status/launch-budget-rows.test.ts::STOP-CAMPAIGN below the line says that no worker fits under it`
- [ ] AC3: the command prints both, for 40% and for 39.5% with `--floor 40` - test: `scripts/campaign-status.test.ts::--mode catchup --floor says in both rows that the campaign stops at the pinned line`

## Task Breakdown
- [ ] **T1 Tests** - the three tests above. - **AC**: each fails on the base commit.
- [ ] **T2 Rows** - `CatchupInput.pinned`, the Pacing sentences, the Budget sentence, the wiring in `launch-summary.ts` and `launch-cli.ts`. - **AC**: AC1, AC2, AC3; the committed summary fixtures do not change.
- [ ] **T3 Build** - `bun run build`. - **AC**: a second build changes no file.

## Quality Gate Results
| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `ac_mapping` | PASS |
| `critical_files_exist` | PASS |

## Sprint Contract
Done when the head is green in CI, an independent review found no open blocker, and no fixture of the launch summary changed.
