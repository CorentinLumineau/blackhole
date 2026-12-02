---
type: plan
summary: "Expose the archivable deprecated-doc count as a doc_lifecycle panel and a Docs lifecycle dashboard row in campaign-status, modelled on doc_carry"
status: archived
outcome: implemented
review_trigger: "on issue-close #1717"
created: 2026-12-01
last_updated: 2026-12-01
---
# Plan: doc_lifecycle panel and dashboard line (issue #1717)

## Objective
`campaign-status` reports how many deprecated docs `planArchive` (`scripts/lib/doc-curate.ts:112`) would archive, plus the open `docs-lifecycle: archive` task issue when one exists. Data: `run.doc_lifecycle` (+ `doc_lifecycle_error`) beside `doc_carry`. Dashboard: a fifth Run row `Docs lifecycle` rendered `- **Docs lifecycle:** N archivable (task #X)` or `(not filed)`. Gate: `docs_governance.enabled === true` AND `<repo>/documentation/` is a directory; otherwise `null` and the row reads `off (docs governance off)`. Kaizen plays no part (ADR-068). Design choice: a fifth `RUN_ROW_KEYS` row (reuses the `run` dataset, the text dashboard and `--html`, with no new dataset id or template panel), not a new dataset.

Pareto: gain 5, effort 4, priority 35 (>= 30).

## Touch-Paths
- `scripts/campaign-status.ts` (add `readDocLifecycle` after `readDocCarry` ending ~l.206; pass `docLifecycle:` at the `buildStatusReport` call ~l.153; extend import l.12)
- `scripts/lib/campaign-status/types.ts` (new `DocLifecycle` type after `DocCarry` ~l.542-551; `RunPanel` ~l.530-533 gains `doc_lifecycle`, `doc_lifecycle_error`)
- `scripts/lib/campaign-status/run-state.ts` (`RUN_ROW_KEYS` l.10 add `'Docs lifecycle'`; `DocLifecycleRead` type near l.65; `buildRunPanel` l.92-108; new `docLifecycleValue` after `docCarryValue` l.138; `runRows` l.158-161)
- `scripts/lib/campaign-status/report.ts` (`StatusReportInput` ~l.68 add `docLifecycle?`; `buildRunPanel` call ~l.444)
- `scripts/lib/campaign-status/run-state.test.ts`, `data.test.ts` (~l.135-138), `dashboard.test.ts` (~l.408), new `scripts/lib/campaign-status/doc-lifecycle.test.ts` (modelled on `doc-carry.test.ts`)
- `src/references/coordinator-dashboard.md` (~l.137: `run` dataset row list and `doc_lifecycle`), `src/references/config-template.md` (~l.370: add a `docs_governance.enabled` coverage row `run` / `Docs lifecycle` / `Kaizen and staging`, only if `docs_governance.enabled` is a registered key; otherwise extend the `docs_governance.write_governance` row note)
- `documentation/INDEX.md` only via regeneration (`bun run scripts/generate-doc-index.ts --write`) when the carry step promotes the staged plan
- Plus all generated dist trees per `scripts/lib/build/targets.ts` (the `src/references/**` edits rebuild them via `bun run build`; CI or the implementer builds, never hand-edit).
- Not touched: `scripts/lib/doc-curate.ts` (consumed read-only), `status-dashboard/index.html`, `status-coverage.check.ts` (reads `RUN_ROW_KEYS`, picks up the new key automatically).

## Documentation Impact
- `src/references/coordinator-dashboard.md` `run` dataset description (add `doc_lifecycle`, `doc_lifecycle_error`, fifth row).
- `src/references/config-template.md` Status page coverage table (see above); `status-coverage.check.ts` must stay green (V-CONFIG-03).
- ADR-068 Consequences already names this slice as a follow-up; no ADR amendment needed (no reversal).

## Task Steps (TDD: tests first, red before green)
1. **T1 types + pure builder.** In `types.ts` add `DocLifecycle = { archivable: number; task: number | null }` and the two `RunPanel` fields. In `run-state.ts` add `DocLifecycleRead = DocLifecycle | { error: string } | null`, thread through `buildRunPanel` (mirror `dcError` handling l.95-106), add `docLifecycleValue` and the `Docs lifecycle` row.
   **AC**: `run-state.test.ts` asserts `valueOf(runRows(buildRunPanel({..., docLifecycle: {archivable: 3, task: 1720}})), 'Docs lifecycle')` equals `3 archivable (task #1720)`; `{archivable: 0, task: null}` equals `0 archivable (not filed)`; `null` equals `off (docs governance off)`; `{error: 'x'}` equals `unreadable (x)`. All four fail before the change (key absent).
2. **T2 reader.** `readDocLifecycle(campaignDir, config, queue)` in `campaign-status.ts`: return `null` unless `config.docs_governance?.enabled === true` and `fs.statSync(<repoRoot>/documentation).isDirectory()` (repoRoot = `path.dirname(campaignDir)`); else `planArchive(repoRoot).archivable.length`; `task` = lowest-numbered same-repo (`isSameRepoKey`) queue issue with `title` starting `docs-lifecycle: archive` and status not in `DONE_STATUSES`, else `null`; a throw returns `{error: message}` (same shape as `readDocCarry` catch). Do not gate on `write_governance` (the issue gates on `enabled` plus the directory only).
   **AC**: `doc-lifecycle.test.ts` through `collectStatusReport` (temp repo): (a) enabled + one deprecated doc past the window (`last_updated` older than `DOC_HEALTH_THRESHOLDS.deprecationWindowDays`) + no queue match yields row `1 archivable (not filed)`; (b) same plus queue issue `{title: 'docs-lifecycle: archive 1 deprecated docs…', status: 'ready'}` yields `1 archivable (task #N)`; (c) a merged one is ignored (`not filed`); (d) `docs_governance` absent or `enabled: false` yields `off (docs governance off)` and `report.run.doc_lifecycle === null`; (e) enabled but no `documentation/` dir yields `off`; (f) `write_governance: false` with enabled still reports the count. Each fails before T2.
3. **T3 wiring.** `report.ts` input + `buildRunPanel` call; `campaign-status.ts` passes `docLifecycle: readDocLifecycle(...)`.
   **AC**: `data.test.ts` "run dataset" case expects keys `['Run route','Decisions','Coordination','Doc carry','Docs lifecycle']` (was four; fails before); `dashboard.test.ts` `renderRunSection` prints `- **Docs lifecycle:** off (docs governance off)` for a default view; `report.run.doc_lifecycle` present in `--json` output of `collectStatusReport`.
4. **T4 docs.** Update `coordinator-dashboard.md` l.137 and `config-template.md` coverage row.
   **AC**: `bun run scripts/checks/status-coverage.check.ts` (single check, repo root) exits 0 and `grep -n "Docs lifecycle" src/references/coordinator-dashboard.md src/references/config-template.md` returns a hit in each file.

## Test Plan
Public seam only: `buildRunPanel`/`runRows` (pure), `collectStatusReport` (I/O against a real temp repo, no mocking of `planArchive`), `renderRunSection`. Write tests first and confirm red. Local runs are scoped per `ci-first-verification`: the four named test files plus `status-coverage.check.ts`, via `with-test-lock` after the memory/CPU gate; the full suite, `bun run build` output drift and `verify` run in CI only.

## Codebase Conventions
- Panel shape mirrors `doc_carry`: `X | null` plus `X_error: string | null` on `RunPanel`; reader returns `null | value | {error}`; `buildRunPanel` splits the error (`run-state.ts:95-106`).
- Rows are keys of `RUN_ROW_KEYS`; `status-coverage.check.ts:72` and the `run` dataset consume it, so a new key must also appear in `runRows`' `values` record (compiler-enforced via `Record<(typeof RUN_ROW_KEYS)[number], string>`).
- Reuse `planArchive` and `DONE_STATUSES`/`isSameRepoKey` (`V-INT-02`); no new duplicate of the archival sweep logic in `phase-loop.md` l.299, which keys the task issue off the same `docs-lifecycle: archive` title prefix.
- `planArchive` does a bounded `documentation/` walk plus an outside-citation scan per call; status runs every orchestrator turn, so keep the single call (no per-issue loop) and note the cost in the PR.

## Contended Paths (open PRs, checked with `gh pr diff --name-only` at base 1bd2c633)
- **#1720 (route-artifacts)**: touches `scripts/lib/campaign-status/types.ts` (our edit region ~l.530-551 may textually conflict if #1720 edits `DocCarry`/`RunPanel`), plus `scripts/lib/campaign-status/record.ts`, `scripts/campaign-record.ts`, `scripts/lib/route-artifacts.ts`, `src/references/orchestrator-dispatch.md`/`decision-parking.md`/`phase-implement.md`/`claude-code-native.md`, `blackhole-vcodes.md`. Rebase onto it if it merges first; re-read `types.ts` before editing.
- **#1719 (backlog hygiene)**: touches `src/references/config-template.md`, `forge-sync.md`, `launch-gate.md`, `hunt/backlog.md`, `src/SKILL.md`, `package.json`, `scripts/lib/forge-adapter/*`. Overlap with us: `src/references/config-template.md` (different rows, expect a clean three-way merge) and generated dist trees.
- **Both** touch `documentation/INDEX.md` (generated): resolve with `bun run scripts/generate-doc-index.ts --write`, never by hand (`merge-conflict-protocol.md`). No overlap in `scripts/campaign-status.ts`, `run-state.ts`, `report.ts` or `coordinator-dashboard.md`.

## Execution Strategy & Stop Conditions
- If `docs_governance.enabled` is not read from `config` the same way `readDocCarry` reads it, then stop and reuse that exact expression.
- If `status-coverage.check.ts` fails after T4, then halt and fix the coverage row before any further edit.
- If the `DocCarry`/`RunPanel` hunk in `types.ts` conflicts with #1720, then rebase and re-apply rather than force-merge.

## Critical Files
- `scripts/lib/doc-curate.ts`
- `scripts/lib/campaign-status/run-state.ts`
- `scripts/campaign-status.ts`

## Quality Gate Results
(Quick track; the Standard-only CLI gate is not run.) touch_paths_declared: PASS. schema_baseline: PASS (additive fields only; no API/schema drift, `--json` gains `run.doc_lifecycle`). ADVISORY touch_paths_ssot_gap: src edit implies generated-tree rebuild, stated in Touch-Paths.
