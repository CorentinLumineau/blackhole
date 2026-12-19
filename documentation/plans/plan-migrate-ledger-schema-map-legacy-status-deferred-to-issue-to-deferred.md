---
type: plan
summary: "Map legacy ledger status deferred_to_issue to deferred in LEGACY_STATUS_ALIASES so migrate-ledger-schema.ts fixes V-LEDGER-01 (issue #2598)"
status: archived
outcome: implemented
review_trigger: "on issue-close #2598"
created: 2026-12-19
last_updated: 2026-12-19
---

# Plan - Issue #2598

## Objective

`scripts/migrate-ledger-schema.ts`, the documented V-LEDGER-01 remedy, leaves a findings-ledger row with the legacy literal `status: "deferred_to_issue"` unchanged, because `LEGACY_STATUS_ALIASES` (`scripts/lib/worker-json/constants.ts`) has no `deferred_to_issue` key. Map it to `deferred` so the migration rewrites it and V-LEDGER-01 then passes. Root cause: the alias table omits a spelling real ledgers carry (seven rows hit it on 2026-12-19). Harder alternative considered and rejected: special-casing the value inside the migration script. The alias table is the single table both the migration and V-LEDGER-01's hint read, so one key fixes both and keeps one source of truth.

## Touch-Paths
- `scripts/lib/worker-json/constants.ts`
- `scripts/lib/worker-json/ledger-status.test.ts`
- `scripts/migrate-ledger-schema.test.ts`
- `src/references/findings-ledger.md`

plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
`src/references/findings-ledger.md` legacy-status list (line ~52) gains `deferred_to_issue`→`deferred`; its compiled copies regenerate via `bun run build`. No other companion docs.

## Task Steps
1. Failing tests first. In `scripts/migrate-ledger-schema.test.ts` add a row `{ id: 'F-d', issue_ref: 1, pr_ref: null, status: 'deferred_to_issue', deferred_to_issue: 42 }` to a migration case and assert it becomes `status: 'deferred'` with `deferred_to_issue` still `42` and no `reason` injected (`deferred` takes none). In `ledger-status.test.ts` assert `normalizeStatus('deferred_to_issue')` is `'deferred'` and `isLegacyStatus('deferred_to_issue')` is true.
2. Add `deferred_to_issue: 'deferred',` to `LEGACY_STATUS_ALIASES` in `constants.ts`.
3. Add `` `deferred_to_issue`→`deferred` `` to the legacy-status parenthetical in `src/references/findings-ledger.md`.
4. `bun run build` to regenerate dist trees (never hand-edit them).

## Task Breakdown
- [ ] **TDD Baseline**: run the two touched test files first, scoped, through `with-test-lock`. **AC**: pass counts quoted.
- [ ] **Write failing tests** (step 1). **AC**: both new assertions fail before the alias line lands, for the missing-alias reason.
- [ ] **Add alias + doc line** (steps 2-3). **AC**: the new assertions pass; `grep -n "deferred_to_issue.*deferred" scripts/lib/worker-json/constants.ts src/references/findings-ledger.md` matches in both files; no file outside Touch-Paths modified.
- [ ] **Regenerate + verify**: `bun run build`, then scoped lint and the two test files. **AC**: build clean; `bun run verify` V-LEDGER-01 does not flag a `deferred_to_issue` status row; CI on the pushed head is the full-suite evidence.

## Sprint Contract
Done when `migrate-ledger-schema.ts` turns `{status: "deferred_to_issue", deferred_to_issue: N}` into `status: "deferred"`, V-LEDGER-01 passes afterwards, the doc list matches the table, and the write guard still refuses a new legacy-status row (the guard reads no alias table, unchanged).
