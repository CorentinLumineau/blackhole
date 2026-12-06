---
type: plan
summary: "Mark an owner-pinned catchup floor with an explicit --pinned-floor flag instead of 0.05-pt tolerance"
status: archived
outcome: implemented
review_trigger: "on issue-close #2011"
created: 2026-12-06
last_updated: 2026-12-06
---

# Plan - Issue #2011

## Objective
Replace the 0.05-pt `PINNED_FLOOR_TOLERANCE_PCT` proximity guess in `workersAtFloor` with an explicit pinned marker, so a floor computed minutes earlier and passed again is treated as the rising line (`PACE-WAIT`), and only an owner-set floor ends the run (`STOP-CAMPAIGN`). Pareto: gain 5, effort 3, priority 40 (>= 30).

## Touch-Paths
- `scripts/lib/catchup.ts`
- `scripts/lib/catchup.test.ts`
- `scripts/usage-budget.ts`
- `scripts/usage-budget.test.ts`
- `src/references/phase-catchup.md`
plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
`src/references/phase-catchup.md` (steps 4 and 6). `scripts/usage-budget.test.ts` is added to Touch-Paths because its "0 floor pinned by the owner" test must pass the new flag.

## Task Steps
1. Failing-first, `scripts/lib/catchup.test.ts`: (a) a floor equal to the line computed 6+ minutes earlier, passed without the marker, with usage within `MIN_FIT_GAP_PCT` of it, yields `PACE-WAIT` with `wake_at` > now; (b) the same inputs with the marker yield `STOP-CAMPAIGN` ("pinned floor"). Update the existing `workersAtFloor with a pinned --floor` tests to pass the marker.
2. `scripts/lib/catchup.ts`: add a trailing `pinned = false` parameter to `workersAtFloor`; replace the tolerance branch with `if (pinned) return STOP-CAMPAIGN ...`; delete `PINNED_FLOOR_TOLERANCE_PCT` and the now-unused `presetLine` computation (keep `computePaceFloor` import, still used at line 229). Update the doc comment above the function.
3. `scripts/usage-budget.ts`: accept `--pinned-floor` (boolean, via `parseFlags`; add to the known-flag list and `USAGE`); fail with exit 2 when given without `--floor`; pass it as the new argument. Header comment documents it.
4. `scripts/usage-budget.test.ts`: the "0 floor pinned by the owner" test passes `--pinned-floor`; add tests: `--pinned-floor` without `--floor` exits 2; an unmarked 0 floor with usage at the line yields `PACE-WAIT`.
5. `src/references/phase-catchup.md` step 4 (flag in the gate command line) and step 6: recompute the floor every round with `pace-floor.ts` and pass it unmarked; add `--pinned-floor` only for an owner-set `--floor`.
6. Run `bun run build` to regenerate dist trees; verify locally with one scoped `bun test scripts/lib/catchup.test.ts scripts/usage-budget.test.ts` through `with-test-lock`; CI runs the full suite.

## Acceptance Criteria
- **AC1**: `bun usage-budget.ts --floor 70 --pinned-floor` at usage within 1 pt of 70 prints `STOP-CAMPAIGN`; the same without `--pinned-floor` and a floor equal to the current line prints `PACE-WAIT` (tests in `catchup.test.ts`, `usage-budget.test.ts`).
- **AC2**: failing-first test: a floor computed a few minutes earlier, passed without the marker, yields `PACE-WAIT`, not `STOP-CAMPAIGN`; fails on the pre-change code.
- **AC3**: `grep -rn PINNED_FLOOR_TOLERANCE_PCT scripts src` returns nothing (scope: `scripts/`, `src/`; no exemptions).
- **AC4**: `phase-catchup.md` step 6 states recompute-each-round with `pace-floor.ts` and pin only an owner-set floor via `--pinned-floor`.

## Execution Notes
Out of scope: NO-SPAWN wake (sibling). Depends on #2009 (same files); rebase onto it if merged first. Data-structure orientation: `workersAtFloor`'s sole production caller is `scripts/usage-budget.ts:156`.
