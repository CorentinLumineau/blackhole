---
type: plan
summary: "Plan: refuse out-of-enum findings-ledger status in state-write-guard, with legacy-status migration"
status: archived
outcome: implemented
review_trigger: "on issue-close #1734"
created: 2026-12-01
last_updated: 2026-12-01
---

# Plan - Issue #1734

## Objective
`validateStateWrite` (entity key `findings`) must refuse a ledger row whose `status` is outside the documented enum, as it already does for queue `status`/`phase`. Observed failure: rows with status `fixed` passed the guard, `promote-review-artifact.ts` (`scripts/lib/promote-review-artifact.ts:78-80`) treated them as non-terminal and rendered CHANGES REQUESTED on an approved PR, and `check-review-artifact` agreed. Priority: Gain 7 x (11 - Effort 3) = 56 (>= 30, proceed).

## Design Decision (live-ledger legacy statuses; revision 2)
Live ledger carries `archived` x12, `retracted` x1, `wontfix` x2 (no `fixed`, no null status; plus 534 resolved / 261 open / 84 deferred / 31 fixed-in-pr). The migration writes through `installStateFile` -> `validateStateWrite`, so a guard that validates every candidate row would make a ledger holding any out-of-enum status unwritable and unmigratable (chicken-and-egg).
Chosen: **diff-based guard + migration-only alias map**.
1. `ledgerEnumError(candidateRows, liveRows)` refuses a row only when its `status` is present, not in `LEDGER_STATUSES`, AND differs from the status of the live row with the same `id` (or the row has no live row). A row already out-of-enum and unchanged in the live ledger passes, so a legacy ledger stays writable and the migration can run; a NEW out-of-enum write (e.g. `fixed`) is refused.
2. `LEGACY_STATUS_ALIASES` (`archived->resolved`, `retracted->wrong`, `wontfix->not-worth`, `fixed->fixed-in-pr`) is used only by the migration and by V-LEDGER-01's hint (mirrors `LEGACY_SEVERITY_ALIASES`, `constants.ts:27-36`); the guard does not consult it. The `fixed` alias covers a ledger holding `fixed` rows (none live today).
3. Scope: `migrate-ledger-schema.ts:119-121` hard-codes root to the plugin's own `.blackhole`, so the remedy runs on this repo's ledger only. Consumer-ledger support (`--ledger <path>`) is out of scope: the implementer files a follow-up issue (`deferred_to_issue`) at implement time; the guard refusal string says "run scripts/migrate-ledger-schema.ts in the blackhole plugin (this repo's ledger only)" and docs say the same.
Strongest case for the rejected alternative (aliases accepted by the guard forever): simpler guard, no live-row lookup; rejected because it leaves three undocumented statuses permanently writable and `promote-review-artifact.ts` still treats them as blocking.

## Touch-Paths
- `scripts/lib/worker-json/constants.ts` (near :94 `OUTCOME_STATUSES`, :27-36 alias/normalize helpers): add `LEDGER_STATUSES`, `LEGACY_STATUS_ALIASES`, `isLegacyStatus`, `normalizeStatus`.
- `scripts/lib/state-write-guard.ts` (:46-47 entity-key comment, :62 `queueEnumError`, :65-67 dispatch): add `ledgerEnumError(candidate, live)` and wire for entity key `findings`; the live file must be read for the findings branch.
- `scripts/lib/state-write-guard.test.ts`
- `scripts/checks/ledger-schema.check.ts` (:8-12 header comment, :60-70 severity/outcome rules): rewrite the "zero drift" header claim; flag out-of-enum and legacy status.
- `scripts/verify.ledger-schema.test.ts`
- `scripts/migrate-ledger-schema.ts` (:43-70 `migrateFindings`): rewrite legacy status.
- `scripts/migrate-ledger-schema.test.ts`
- `src/references/findings-ledger.md` (:42 status row): document the closed set, legacy aliases and migration in a separate sentence; plus all generated dist trees per `scripts/lib/build/targets.ts`.
- `.blackhole/plans/issue-1734.md` (this file)

## Documentation Impact
`src/references/findings-ledger.md` status row (and `blackhole-state.md` § Write protocol guard bullet list if it enumerates the refusal causes: one added bullet). No new doc under `documentation/`; search-before-write: no new file.

## Critical Files
- `scripts/lib/state-write-guard.ts`
- `scripts/lib/worker-json/constants.ts`

## Codebase Conventions
- Enum SSOT lives in `scripts/lib/worker-json/constants.ts` (`SEVERITIES`, `OUTCOME_STATUSES`); guard imports enums (queue: `QUEUE_STATUSES`/`QUEUE_PHASES` from `campaign-status/queue.ts`).
- Legacy-value pattern: `LEGACY_SEVERITY_ALIASES` + `isLegacySeverity` + `normalizeSeverity` (constants.ts:27-36), reported by V-LEDGER-01, rewritten by `migrate-ledger-schema.ts`. Reuse, do not invent (`V-INT-02`/`V-INT-03`).
- Guard refusal strings name the entry, value, valid values and the remedy; mirror `queueEnumError` (state-write-guard.ts:62-77, in particular the `value === undefined || (typeof value === 'string' && allowed.includes(value))` pass condition at :68-72).
- Data-structure orientation (#917): `LEGACY_STATUS_ALIASES` is keyed by legacy value -> canonical status; the consumer pattern is `LEGACY_SEVERITY_ALIASES[severity]` at constants.ts:36 (key = old spelling, value = new). ACs use `Object.hasOwn`/index lookups on that axis. Live rows are matched to candidate rows by the row's `id` field (`F-NNNNN`).
- Comment discipline: no issue numbers in source comments (`V-DOC-06`); the regression tests may carry the issue number in the test name only.

## Database/API Schema Changes
Ledger `status` enum is closed: `open | fixed-in-pr | deferred | resolved | wrong | intentional | not-worth` (unchanged documented set). Legacy values (`archived`, `retracted`, `wontfix`, `fixed`) are tolerated by the guard only when unchanged from the live row, flagged by V-LEDGER-01, rewritten by the migration. Row `reason` rule for outcome statuses unchanged. Guard exit codes unchanged (0/1/2); the only new refusal is exit 1 with reason `ledger entry <id> has status "<v>" - valid values: ...`. `ledgerEnumError` takes the live rows as a second argument (internal signature, not exported API).

## Dependency Blast-Radius
Consumers of `OUTCOME_STATUSES` / ledger status vocabulary: `scripts/lib/promote-review-artifact.ts:47,80`, `scripts/lib/review-noise-report.ts:1,6,65`, `scripts/checks/ledger-schema.check.ts:3,31,73`, `scripts/verify.ledger-schema.test.ts:5`. This plan does not change `OUTCOME_STATUSES` (additive new exports only), so those are unaffected. Findings writers through `installStateFile` that the guard now constrains: `scripts/forge-sync.ts:101` (writes an empty ledger only), `scripts/triage-deferred-findings.ts:181`, `scripts/migrate-ledger-schema.ts:106`, plus `*.test.ts` fixtures that call `installStateFile`/`validateStateWrite` with `entityKey: 'findings'`. Executed command (scoped, not a scripts-wide `status:` grep): `grep -rn "entityKey: 'findings'\|, 'findings')" scripts --include=*.ts`, then read each hit's row-status source; record `executed: <command> -> <result>` in the PR `## Blast-Radius Evidence`. A writer emitting a new non-enum status is fixed in this PR only if inside Touch-Paths, else filed as an issue.

## Execution Strategy & Stop Conditions
- If the live ledger contains a status in neither `LEDGER_STATUSES` nor `LEGACY_STATUS_ALIASES` (re-count at implement time with jq), then stop and add it to the alias map or file an issue before proceeding.
- If a findings writer in the blast-radius grep emits a non-enum status that is outside Touch-Paths, then abort that fix, file an issue (`deferred_to_issue`) and keep the guard change.
- If the guard refuses the migration's own output in `runMigration` against a legacy fixture, then revert the guard wiring and re-check the live-row diff logic before proceeding.
- Memory is low: run only scoped tests (`bun test scripts/lib/state-write-guard.test.ts` etc.) through `with-test-lock`; CI runs the full suite.

## Task Breakdown
- [ ] **TDD Baseline Verification**: Run scoped baseline tests for the three touched test files first. — **AC**: baseline pass/fail counts for `state-write-guard.test.ts`, `verify.ledger-schema.test.ts`, `migrate-ledger-schema.test.ts` quoted in completion evidence.
- [ ] **Write Failing Tests**: (a) `state-write-guard.test.ts`: with entity key `findings`, a candidate row `status: "fixed"` that is new or changed vs the live row is refused with reason containing `"fixed"` and `valid values`; non-string/null `status` (`null`, `5`) is refused; `status: undefined`/absent key passes; each of `LEDGER_STATUSES` is accepted; a row holding `archived` (or `fixed`) identical to the live row with the same `id` passes; the same row changed to a different out-of-enum value, or with no live row, is refused; queue entity behavior unchanged. (b) `verify.ledger-schema.test.ts`: `findLedgerSchemaDrift` flags `status: "fixed"` and flags `archived` with a migrate hint; flags a non-string status. (c) `migrate-ledger-schema.test.ts`: `archived -> resolved`, `retracted -> wrong`, `wontfix -> not-worth` and `fixed -> fixed-in-pr`; a ledger fixture holding `fixed` (and legacy rows) migrates through `runMigration` without a guard refusal; the outcome-target rows get a non-empty single-line `reason` (a non-blank existing reason preserved; a fixture row with `reason: null` and one with a whitespace-only reason both receive `migrated from legacy status "<old>"`); second run reports 0 changed. — **AC**: each new test exists and fails for the expected reason (no refusal / no flag / status unchanged) before implementation.
- [ ] **Add status SSOT to constants.ts**: export `LEDGER_STATUSES` (7 documented values; `OUTCOME_STATUSES` members must be a subset), `LEGACY_STATUS_ALIASES: Record<string,(typeof LEDGER_STATUSES)[number]>` = `{archived:'resolved', retracted:'wrong', wontfix:'not-worth', fixed:'fixed-in-pr'}`, `isLegacyStatus` (own-key check like `isLegacySeverity`), `normalizeStatus`. — **AC**: `bun test scripts/lib/worker-json` scoped run green; a test asserts `OUTCOME_STATUSES.every(s => LEDGER_STATUSES.includes(s))` and `Object.values(LEGACY_STATUS_ALIASES).every(v => LEDGER_STATUSES.includes(v))`.
- [ ] **Guard**: add `ledgerEnumError(candidateRows, liveRows)` in `state-write-guard.ts` (pass condition mirrors `queueEnumError`: `status === undefined` or a string in `LEDGER_STATUSES`; any other value, including `null` and non-strings, is refused unless the live row with the same `id` carries the identical value; refusal names row id, value, valid values and the remedy "run scripts/migrate-ledger-schema.ts in the blackhole plugin (this repo's ledger only)") and call it for entity key `findings` next to the queue branch at :65-67. Update the :46-47 comment. — **AC**: guard tests from step 2 pass; `bun scripts/lib/state-write-guard.ts --tmp <fixture with new status fixed> --live <fixture without it> --entity-key findings` exits 1 with the refusal reason on stderr, and exits 0 when tmp and live both carry the same legacy status.
- [ ] **V-LEDGER-01**: in `ledger-schema.check.ts` add rule: status present and not in `LEDGER_STATUSES` -> violation (legacy values add `; run scripts/migrate-ledger-schema.ts to rewrite it`); rewrite the :8-12 header comment so it no longer claims the live ledger carries zero drifted rows (until migrated, the maintainer's live ledger reports 15 legacy-status rows). — **AC**: `verify.ledger-schema.test.ts` green incl. the new cases; existing outcome-reason tests unchanged and green; `grep -c "zero drifted rows" scripts/checks/ledger-schema.check.ts` returns 0.
- [ ] **Migration**: `migrateFindings` rewrites legacy status via `normalizeStatus`; when the target is in `OUTCOME_STATUSES` and `reason` is absent, null, non-string or blank after trim, set `migrated from legacy status "<old>"`; count as changed. — **AC**: `migrate-ledger-schema.test.ts` green; second run on migrated fixture returns `changed: 0`; guard accepts the migrated output (`runMigration` against temp fixtures, including the `fixed` and `reason: null` ones, succeeds).
- [ ] **Docs**: update `src/references/findings-ledger.md` status row so it lists exactly the 7 enum values (`open`, `fixed-in-pr`, `deferred`, `resolved`, `wrong`, `intentional`, `not-worth`) and nothing else; state in a separate sentence below the row that legacy `archived`/`retracted`/`wontfix`/`fixed` are rewritten by `scripts/migrate-ledger-schema.ts` (this repo's ledger only); add one bullet to `blackhole-state.md` § Write protocol if it lists guard refusal causes. Generated trees are rebuilt by CI/`bun run build` per repo flow, not locally under low memory. — **AC**: each of the 7 values appears as an exact backticked string in the status row (checked by grep per value) and the row contains none of `archived`, `retracted`, `wontfix`; `grep -c "retracted" src/references/findings-ledger.md` >= 1 (separate sentence); verify (CI) shows no build-tree drift.
- [ ] **Verify Integrity**: scoped tests + `tsc`/lint on touched files only, push, read CI; file the follow-up issue for consumer-ledger migration support (`--ledger <path>`). — **AC**: CI green on pushed head, job names and status quoted; PR body carries a bold "**Run `bun run scripts/migrate-ledger-schema.ts` immediately after merge**" note (V-LEDGER-01 is BLOCK and stays red on a machine whose live ledger still holds legacy rows until migrated; expected `15/<n> rows changed` for status, plus any other drift); follow-up issue number quoted.

## Sprint Contract
Done when: (1) a ledger write that introduces or changes a row to an out-of-enum status (`fixed`, `null`, non-string) is refused by the guard; (2) the live ledger (archived/retracted/wontfix present) is still writable and migratable; (3) V-LEDGER-01 reports legacy values until migrated; (4) migration rewrites them idempotently; (5) docs state the closed set; (6) PR body flags the immediate post-merge migration.

## Quality Gate Results
| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | PASS |
| `ac_mapping` | PASS |
| `critical_files_exist` | PASS |
| `mitigation_concrete` | PASS |
| `ac_sweep_conflict` | PASS |
| `ac_sweep_scope` | PASS |
| `touch_paths_ssot_gap` | PASS |
| `ac_facts_literal_bump` | PASS |
