---
type: plan
summary: "Make the ledger write guard refuse wrong/intentional/not-worth rows with no single-line reason, sharing one predicate with V-LEDGER-01"
status: archived
outcome: implemented
review_trigger: "on issue-close #2025"
created: 2026-12-07
last_updated: 2026-12-07
related: [documentation/plans/plan-ledger-status-enum-guard.md]
---

# Plan - Issue #2025

## Objective
Make `state-write-guard.ts --entity-key findings` refuse a new-or-changed ledger row whose `status` is `wrong`/`intentional`/`not-worth` and whose `reason` is blank, absent or multi-line, so V-LEDGER-01 can no longer fail only at the next local verify. Root cause: the reason rule lives only in `scripts/checks/ledger-schema.check.ts:80-81`; the guard (`ledgerEnumError`, `scripts/lib/state-write-guard.ts:127`) checks only the status enum. Fix: extract the reason rule into one shared predicate consumed by both.

## Touch-Paths
- `scripts/lib/worker-json/constants.ts` (new exported predicate beside `OUTCOME_STATUSES` at line 100, which both consumers already import)
- `scripts/lib/state-write-guard.ts`
- `scripts/checks/ledger-schema.check.ts`
- `scripts/lib/state-write-guard.test.ts`
- `src/references/blackhole-state.md` plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
`src/references/blackhole-state.md` § Write protocol: add the reason refusal bullet directly after the `(findings only)` status-enum bullet (line ~134). No other companion doc changes (`findings-ledger.md` already states the rule).

## Task Steps
1. Baseline: run the focused `state-write-guard.test.ts` and `verify.ledger-schema.test.ts` via `with-test-lock`; quote results.
2. Red: in `state-write-guard.test.ts` add cases (fail first): (a) new row `status: intentional`, no `reason` is refused, exit reason names the row id; (b) same row with a single-line `reason` accepted; (c) untouched legacy reasonless row (same id, same status and reason in live) passes; (d) row with `resolution`/`notes` but no `reason` is refused; (e) multi-line `reason` refused; (f) existing row whose status changes to an outcome status without reason refused.
3. Add `isOutcomeReasonMissing(row)` (true when `OUTCOME_STATUSES` includes `row.status` and `reason` is not a non-empty single-line string) to `constants.ts`, moving the exact logic from `ledger-schema.check.ts:79-84`. Read its production consumer sites (`ledger-schema.check.ts:79`, the new guard call) and cite `file:line` in the commit evidence before relying on the `row.status`/`row.reason` axes.
4. `ledger-schema.check.ts`: replace the inline condition with the predicate (violation text unchanged).
5. `state-write-guard.ts`: add `ledgerReasonError(candidate, live)` next to `ledgerEnumError`, using the same new-or-changed rule (skip when the live row with the same `id` has identical `status` and `reason`), and call it after the enum check in the `LEDGER_ENTITY_KEY` branch (~line 326). Refusal text names the row id, status and the rule, and points at adding a one-line `reason`.
6. Edit `src/references/blackhole-state.md`, run `bun run build`, confirm generated trees are consistent.
7. Scout check, then lint/typecheck of changed files; push and read CI for the full suite (ci-first).

## Task Breakdown
- [ ] **Write failing tests**: cases (a)-(f) above in `state-write-guard.test.ts`. — **AC**: `state-write-guard.test.ts` contains tests whose names cover refused-without-reason, accepted-with-reason, untouched-legacy-passes, `resolution`-alone-refused; they fail before the guard change.
- [ ] **Shared predicate**: `isOutcomeReasonMissing` exported from `constants.ts`, imported by both the check and the guard. — **AC**: `grep -rn "OUTCOME_STATUSES" scripts/checks/ledger-schema.check.ts scripts/lib/state-write-guard.ts` shows no inline reason logic in either file (scope: those two files, no exemptions); `verify.ledger-schema.test.ts` still green.
- [ ] **Guard refusal**: `ledgerReasonError` wired into `validateStateWrite`. — **AC**: `bun run scripts/lib/state-write-guard.ts --tmp <reasonless-new-row>.tmp --live <ledger> --entity-key findings` exits 1 with stderr naming the row id; the same with a reason exits 0.
- [ ] **Docs**: `src/references/blackhole-state.md` lists the refusal after the status-enum bullet; build regenerated. — **AC**: `grep -c "requires a non-empty single-line" src/references/blackhole-state.md` >= 1 and `bun run build` leaves no uncommitted diff beyond the intended trees.
- [ ] **Verify**: CI green on the pushed head. — **AC**: CI `verify` job status quoted; V-LEDGER-01 and `V-DRY-01`/`V-INT-02` clean.

## Sprint Contract
Done when the guard refuses a new-or-changed outcome row without a valid single-line `reason`, an untouched legacy row still installs, the check and guard share one predicate, docs list the refusal, and CI is green.
