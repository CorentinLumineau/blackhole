---
type: plan
summary: "ADR-083 slice 1: decision_record contract section, read-only decision journal projection and search CLI"
status: archived
outcome: implemented
review_trigger: "on issue-close #2058"
created: 2026-12-08
last_updated: 2026-12-08
related:
  - documentation/decisions/ADR-083-shared-decision-record-contract.md
  - documentation/decisions/ADR-077-doc-contract-resolved-per-campaign.md
---
# Plan - Issue #2058

## Objective
ADR-083 slice 1: add a `decision_record` section to the doc contract (bundled default plus loader parse and hash), resolve mercure's contract at the path mercure publishes (`schemas/doc-contract.json`), and add a read-only projection module plus search CLI (`scripts/decision-journal.ts`) over the existing decision stores. No store is written; no existing reader changes.

Pareto: Gain 7, Effort 5, Priority 42 (passes V-PARETO-03).

## Touch-Paths
- `scripts/lib/doc-contract.default.json`
- `scripts/lib/doc-contract.ts`
- `scripts/lib/doc-contract.test.ts`
- `scripts/lib/decision-journal.ts` (new)
- `scripts/lib/decision-journal.test.ts` (new)
- `scripts/decision-journal.ts` (new)
- `scripts/decision-journal.test.ts` (new)
- `scripts/generate-doc-index.test.ts` (one assertion: it builds the expected mercure candidate from `DOC_CONTRACT_RELATIVE_PATH`, which the loader change below splits; flagged as a Scope Amendment candidate for the orchestrator)

## Documentation Impact
`documentation/reference/decision-log.md` gains rows via the implementer's decision records (normal flow). `src/references/*` and `config-template.md` need no change: no new config key, no playbook prose. `ARCHITECTURE.md`: None, no constraint added. ADR-083 already documents the design.

## Task Steps
1. **Contract section (data)**. Add `decision_record` to `doc-contract.default.json`: `schema_version`, `fields` (the 11 D1 fields with type and required flag), `kinds` (`owner|parked|pareto|route|impl`), `outcomes` per kind (`parked`: open|answered; `pareto`: filed|deferred|parked|not-worth; `impl`: root-cause|approach|reuse|refactor|improvement|other), `decision_log_columns` (`PR/Issue`, `Kind`, `Touch Paths`, `Decision`, `Why`).
   **AC**: `doc-contract.test.ts` asserts `BUNDLED_DOC_CONTRACT.decision_record.kinds` equals the five kinds and `fields` lists all 11 D1 names.
2. **Loader parse + mercure path**. In `doc-contract.ts`: add `decision_record` to `DocContract`; parse it with the existing `parseSection` pattern (absent keeps the bundled section; wrong type or empty enum rejects that file with a reason, same fall-through as other sections). Add `MERCURE_CONTRACT_RELATIVE_PATH = 'schemas/doc-contract.json'` and use it in `defaultMercureContractPaths` only; the consumer candidate keeps `DOC_CONTRACT_RELATIVE_PATH` (V-PAT-05: the old mercure path is replaced, not kept alongside). `hashDocContract` already canonicalizes the whole object, so the new section is covered with no hash change.
   **AC**: tests (a) `defaultMercureContractPaths` ends with `schemas/doc-contract.json` under an installed root, (b) a mercure fixture whose `decision_record.kinds` differs from bundled resolves with that section and its `hashDocContract` differs from the bundled hash, (c) a malformed `decision_record` falls through with a `fellBackBecause` reason, (d) a real-shaped mercure file with no `decision_record` (mercure publishes none until its slice 3) resolves with the bundled section.
3. **Projection module** `scripts/lib/decision-journal.ts`. Export `buildDecisionJournal(campaignDir, opts) -> {records, skipped}` and `filterRecords(records, filters)`. Sources, each read through the existing helper, never re-read: owner rows via `readDecisions` (`scripts/lib/campaign-status/record.ts:93`); parked via `readPendingDecisions` (`pending-decisions.ts`, wrapped so a throw counts into `skipped`); scope via `readScopeEntries` (`record.ts:42`; the code's `blocked_upstream` maps to ADR `blocked-upstream`); ledger `routing_decisions[]` and `findings[]`, `queue.json` `issues[].pareto`, and `decision-log.md` Records rows (columns from the contract) via the repo's JSON read helper and one table-row split. Mapping is ADR-083 D2. Ids are `<kind>:<native id>`, else `<store>#<row index>`. A source row failing the contract field check is skipped and counted. A `V-SEC-*` finding projects only V-code and issue/PR ref (`text` = the code, `reason` null) unless `includeSecurityText`. Archived log rows (`documentation/reference/_archive/decision-log-*.md`) load only with `includeArchives`. Output is newest first with a stable tie-break on `id`. Records without a native timestamp take the store's `refreshed_at`, else `set_at`/`created_at`.
   **AC**: `decision-journal.test.ts` builds a fixture campaign dir with at least one row per kind and per `pareto` outcome (filed, deferred, parked, not-worth) and asserts every record passes a contract-driven field check (types, enum membership, required fields).
4. **Filters**. `filterRecords` supports `kind`, `issue`, `pr`, `actor`, `since`, `text` (case-insensitive over `text` and `reason`); with no `kind`, `route` records are excluded.
   **AC**: one test per filter returns only matching records; `route` records appear only under `kind: route`.
5. **CLI** `scripts/decision-journal.ts`. Use `parseFlags` from `scripts/lib/argv-flags.ts` (V-INT-02, V-ARGV-01 scope). Flags: `--campaign-dir`, `--json`, `--kind`, `--issue`, `--pr`, `--actor`, `--since`, `--text`, `--include-archives`, `--include-security-text`. `--json` prints `{records, skipped}`; the default prints a compact table. Exit 2 on an unknown `--kind` or non-numeric `--issue`/`--pr`. The CLI opens no file for writing.
   **AC**: `decision-journal.test.ts` (CLI) runs the script against the fixture with `--json` and asserts one record per fixture row plus `skipped: 0`, and exit 2 on a bad flag value. Invocation in tests and docs uses the `bun run --cwd <root> scripts/decision-journal.ts` form (V-CWDPIN-01 not applicable: not in `TARGET_SCRIPTS`).
6. **Read-only proof**. 
   **AC**: a test snapshots every file under the fixture campaign dir (path plus sha256), runs `buildDecisionJournal` and the CLI, and asserts the snapshot is unchanged. `git diff --stat main -- scripts/lib/concept-approval.ts scripts/campaign-record.ts` is empty (checked at review).
7. **Malformed rows**.
   **AC**: fixtures with a malformed `owner-decisions.json` row, a pending-decisions file that makes `readPendingDecisions` throw, and a broken decision-log table row each produce `skipped >= 1` and never throw; valid sibling rows still project.
8. **Security text**.
   **AC**: a `V-SEC-03` ledger finding with a summary and reason projects with neither string by default (assert the serialized output does not contain them) and carries both with `includeSecurityText` / `--include-security-text`.
9. **Update the displaced test**. In `scripts/generate-doc-index.test.ts` replace the `DOC_CONTRACT_RELATIVE_PATH` mercure expectation with `MERCURE_CONTRACT_RELATIVE_PATH`.
   **AC**: `generate-doc-index.test.ts` passes (single focused local run; CI runs the suite).

Verification: per `ci-first` policy run only `bunx tsc`-level typecheck and the three focused spec files locally through `with-test-lock`; the full suite is CI's job.

## Quality Gate Results
- touch_paths_declared: PASS
- schema_baseline: PASS (the contract JSON gains one optional section; unknown-key handling keeps older loaders working, ADR-083 D3)
- ADVISORY: Touch-Paths in the issue omit `scripts/generate-doc-index.test.ts`; step 9 needs it (widen).
- ADVISORY: data-structure axis checked at call sites: `readDecisions` returns `OwnerDecision[]` (`record.ts:93`), `readPendingDecisions` returns `{next_id, decisions}` (`pending-decisions.ts:115`), and `readScopeEntries` takes the whole config object (`record.ts:42`), not `campaign_scope`.
