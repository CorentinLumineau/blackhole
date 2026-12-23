---
type: plan
summary: "feat(verify): refuse an exception without an approver and an end date (V-EXCEPT-01)"
status: archived
outcome: implemented
review_trigger: "on issue-close #2830"
created: 2026-12-23
last_updated: 2026-12-23
issue: "#2830"
track: standard
supersedes_adr: null
---

# Plan - Issue #2830

## Objective
Every exception to a check names who approved it and when it ends; `verify` fails on one that does not, or that has ended, and the campaign files an issue.

## One pull request, one open decision
This plan is one pull request, "Closes #2830". `V-EXCEPT-01` is the check's result id, without a row in the V-code table, as `V-LINK-01` is today. A table row must arrive with the row-count fact, the eval lock, the coverage map, the enforcement inventory and an end-to-end scenario, which is four top-level directories, one more than a unit may. If the owner wants the row, file it as a follow-up issue with its own plan and a size override before this pull request opens.

## Design decisions
- **What counts (ADR):** an entry that lets one named file, code or item pass a check that would otherwise refuse it, and that a change to this repository could make unnecessary. Not an exception: the module a rule itself designates (the forge command line per backend), what a check never scans, lists that have their own no-growth ratchet, and facts about things outside the repository (external ADR numbers, paths that are not files here).
- **Judged not exceptions, by name, for the record to state:** `e2e/coverage-baseline.json` (named entries with their own no-growth rule); the exemptions of `fixtures/evals/coverage-map.json` (closed reasons, capped by `fixtures/evals/exemption-budget.json`); `SCRIPT_TIER_ROUTES` (says at which tier a script is tested; a judgment the owner may overrule); `AUDIT_CONFORMANCE_EXEMPT_PATHS` (what the check never scans); the forge command line list; `EXTERNAL_ADR_REFS` and the map of #2833 (facts).
- **Registered at the base commit, 38 entries:** `TEST_HYGIENE_ALLOWLIST` 11, the Claude leak `EXEMPTIONS` 9, `KNOWN_VCODE_PARITY_DIVERGENCES` 13, `CONTENT_GATE_GRANDFATHERED` 4, `CURSOR_AGENT_PATH_EXEMPT_FILES` 1, and the two empty `KNOWN_..._EXEMPTIONS` lists. Count again when implementing.
- **One register file** beside the module, one row per entry: list, key, `approved-by`, `until`. The lists stay as they are, so eight check and library files need no edit and no new list is declared in code, which the rule of #2832 would refuse if it started filled.
- **Both directions:** a list entry with no row fails, and so does a row with no entry. A row without `approved-by`, without a real `until: YYYY-MM-DD`, or past it, fails. An entry is valid through its `until` day, in UTC.
- **No invented approval:** migrated rows say `approved-by: migration` and end 90 days after the pull request's date. The check refuses a `migration` row ending later than that one date, so it cannot be extended. An agent never writes another approver; a person does.
- **No list escapes:** every list that `declaredLists` of `scripts/lib/baseline-launch.ts` (#2832) finds under `scripts/` is either registered or named in the register as "not an exception" with a reason (today the forge command line list and the work-environment measurement). Playbooks already run commands in `scripts/lib/` (`state-write-guard.ts`), so the command below needs no top-level script. The definition of a list stays in that one place.
- **The expiry issue:** the module's command files one issue per list and end date, titled `[Kaizen] expired exceptions: <list> until <date>`, and reuses the title search of `scripts/lib/finding-promotion.ts` (#2829). The migrated rows all end on the same day, so this means five issues, not thirty-eight. The playbook runs it when the register exists; without a register it does nothing.

Alternative considered: two fields on each entry in code. The approval sits next to the exception, but it edits eight files with different entry shapes, sets and strings included, and does not fit one pull request.

## Touch-Paths
- `scripts/lib/exceptions-register.json`
- `scripts/lib/exceptions.ts`
- `scripts/lib/exceptions.test.ts`
- `scripts/checks/exceptions.check.ts`
- `scripts/verify.exceptions.test.ts`
- `scripts/lib/finding-promotion.ts`
- `src/references/phase-loop.md`
- `documentation/decisions/ADR-141-exceptions-carry-an-approver-and-an-end-date.md`
- `documentation/decisions/INDEX.md`

Plus all generated dist trees per `scripts/lib/build/targets.ts`.

Depends on the pull requests of #2829 and #2832. Overlap: `phase-loop.md` with #2829 and #2834; the decision index with #2834. ADR-141 is reserved for this change and ADR-142 for #2834.

## Scope Amendments
- 2026-12-23 — widen — `scripts/checks/check-utils.ts` — its header states the number of checks that import it, which a new check raises by one

## Documentation Impact
The new decision record and its index row; one bullet in `phase-loop.md`.

## Critical Files
- `scripts/lib/build/content-gate-facts.ts`
- `scripts/lib/vcode-parity.ts`

## Codebase Conventions
- A check exports `runChecks` and is found by name; its logic is a pure function over inputs, so tests pass lists and a date.
- Forge calls go through `createForgeAdapter`; tests pass a fake adapter.
- A command in `scripts/lib/` has an `import.meta.main` block; a new top-level script would need its own end-to-end scenario.
- A new check has its test at `scripts/verify.<name>.test.ts`.

## Database/API Schema Changes
New file `scripts/lib/exceptions-register.json`: `exceptions[]` of `{list, key, approved-by, until}`, and `not_exceptions[]` of `{list, reason}`.

## Execution Strategy & Stop Conditions
- If the recount finds more lists or entries than above, stop and classify each against the ADR's definition before adding rows.
- If `verify` asks for a coverage unit or a baseline entry, stop: nothing here should add one.
- If #2829 or #2832 is not merged, stop: both modules are reused.

## Issue acceptance criteria, red tests and mutations
Today's date is a parameter in every test.

| # | criterion | red test | mutation it must kill |
|---|---|---|---|
| 1 | No approver or no end date fails | a row without each field, a malformed date and `2026-02-30`, and a list entry without a row: one finding each | accept a missing field; skip the unmatched-entry pass |
| 1b | A row cannot rot | a row whose entry is gone: one finding | skip the unmatched-row pass |
| 2 | A past date fails | `until` yesterday fails, today passes | compare with `<=` |
| 2b | One issue for it | two expired rows of one list and date: one `issueCreate` naming both; a second run: none; nothing expired: no forge call | one issue per row; search open issues only |
| 3 | Migration invents nothing | on the real register, every migrated row says `migration` and ends on the migration date; a `migration` row ending a day later fails | drop the end-date cap |
| 3b | The real tree is covered | the check on this checkout with a fixed date: no finding; a new filled list in neither section: one finding | remove one register row; skip list discovery |
| 4 | An ADR settles what counts | a test reads the record for the definition and each excluded kind | delete the definition |

## Task Breakdown
- [ ] **Failing tests**: the rows of the table. — **AC**: each fails for the missing behavior.
- [ ] **Record**: the decision record and its index row, with the classification of every list. — **AC**: row 4 passes.
- [ ] **Library and register**: the module, its command (`--check`, `--file-expired`) and the migrated rows. — **AC**: rows 1 to 3 pass.
- [ ] **Check**: `exceptions.check.ts` joins the live lists with the register. — **AC**: row 3b passes, `bun run verify` passes, and the check stays within its content budget.
- [ ] **Playbook**: the bullet in `phase-loop.md`, then `bun run build`. — **AC**: `bun run verify` passes, including the script call check.
- [ ] **Mutations**: apply each once and revert. — **AC**: each fails its named test.

## Sprint Contract
Done means the acceptance criteria of the six tasks above. The pull request says that `verify` will fail for everyone the day after the migration date unless a person has approved or removed each row.

## Quality Gate Results
Checked on 2026-12-23, before implementation.

- touch_paths_declared: PASS (judged by hand, for the first pull request)
- schema_baseline: PASS (judged by hand: the register is specified above)
- ac_mapping: PASS (`plan-quality-gate.ts`)
- critical_files_exist: PASS (`plan-quality-gate.ts`)
- mitigation_concrete: PASS (`plan-quality-gate.ts`)
