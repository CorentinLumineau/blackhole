---
type: plan
summary: "Refuse an undocumented ledger verification_mode in state-write-guard at write time"
status: archived
outcome: implemented
review_trigger: "on issue-close #2640"
created: 2026-12-20
last_updated: 2026-12-20
issue: "#2640"
---

# Plan - Issue #2640

## Objective
Make `validateStateWrite` refuse a new or changed findings-ledger row whose `verification_mode` is outside `VERIFICATION_MODES` (`executed`|`reasoned`), at write time, so a bad row (F-01811 `"static"`) never reaches `bun run verify` / doctor D-VERIFY-01. Reuse the shared enum from `scripts/lib/worker-json/constants.ts` (the one `ledger-schema.check.ts:68` already imports) and the existing `LEDGER_MIGRATE_REMEDY`.

## Touch-Paths
- `scripts/lib/state-write-guard.ts`
- `scripts/lib/state-write-guard.test.ts`

## Documentation Impact
None: no doc names the guard's ledger checks beyond its own header comment (`state-write-guard.ts:55-56`), which this plan updates in place.

## Task Steps
1. Test first, in `scripts/lib/state-write-guard.test.ts`, extending `describe('validateStateWrite ledger status enum')` (reuse its `check(candidate, live)` helper, line ~1234): (a) new row `{id:'F-1', verification_mode:'static'}` is refused, reason contains `F-1`, `"static"`, `executed`, and `--ledger`; (b) `executed` and `reasoned` accepted; (c) absent key accepted; (d) unchanged legacy `static` row already in live ledger passes (ledger stays writable and migratable, same rule as status); (e) non-string value (`null`, `5`) refused. **AC**: the new tests fail before the guard change and pass after (`bun test scripts/lib/state-write-guard.test.ts`, scoped).
2. In `scripts/lib/state-write-guard.ts`, import `VERIFICATION_MODES` from `./worker-json/constants.ts` (line 9) and add `ledgerVerificationModeError(candidate, live)` mirroring `ledgerEnumError` (line 231): skip when key absent (`ledger-schema.check.ts:65-67` treats absent as never drift, so use `'verification_mode' in row`), skip when value in `VERIFICATION_MODES`, skip when unchanged against live row by `Object.is`, else return `ledger entry <id> has verification_mode <json> — valid values: <list>. ${LEDGER_MIGRATE_REMEDY}`. Wire it next to `ledgerEnumError` in the `LEDGER_ENTITY_KEY` block (line ~547). Do not duplicate the enum literal. **AC**: `grep -n "'executed'\|'reasoned'" scripts/lib/state-write-guard.ts` returns nothing (scope that file, no exemptions); the enum source is `VERIFICATION_MODES` only.
3. Update the header comment at lines 55-56 to name the `verification_mode` check. **AC**: comment mentions `verification_mode`.
4. Verify locally, scoped: `bun test scripts/lib/state-write-guard.test.ts` and typecheck of the touched file. Full suite runs in CI. **AC**: both green.

## Threat screen
`route.security_review_required` is false: screen inert, no stamp.
