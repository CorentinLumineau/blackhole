---
type: plan
summary: "Plan to withhold the Pareto rationale of a queue issue naming a V-SEC code from the decision journal unless --include-security-text is passed"
status: archived
outcome: implemented
review_trigger: "on issue-close #2073"
created: 2026-12-08
last_updated: 2026-12-08
related:
  - documentation/decisions/ADR-083-shared-decision-record-contract.md
---
# Plan - Issue #2073

## Objective
`projectQueue` in `scripts/lib/decision-journal.ts` projects `pareto.rationale` of every queue issue filed at Pareto >= 30 as the record's `reason`. When the issue's title or labels name a `V-SEC-*` code, that rationale can describe an unfixed vulnerability and reaches the status page Decisions panel. Withhold it unless `includeSecurityText` (`--include-security-text`) is set, and state the withheld text in `status-page.md`.

Pareto: Gain 4, Effort 3, Priority 32 (passes V-PARETO-03).

## Touch-Paths
- `scripts/lib/decision-journal.ts`
- `scripts/lib/decision-journal.test.ts`
- `src/references/status-page.md` plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
`src/references/status-page.md` § Decisions (the `--include-security-text` sentence, about line 237) is rewritten to list exactly what is withheld (V-DOCSYNC-01). No config key, no ADR change: ADR-083 D-security wording is unaffected.

## Task Steps
1. **Failing test first** (`decision-journal.test.ts`). Extend `buildFixture` with two queue entries at priority >= 30: one titled `Harden token check (V-SEC-03)` and one carrying `labels: ['V-SEC-04']` with a title that names no code, each with a distinct `pareto.rationale` string (`QUEUE_SEC_RATIONALE_A`, `_B`); the existing issue 5 keeps its rationale `one PR`. Add a test in the `security findings` describe block. Do not assume the existing `'one PR'` or record-count assertions: update the ones the two new rows change.
   **AC**: the test asserts `JSON.stringify(buildDecisionJournal(dir))` contains neither rationale string, that both rows still project (`pareto:<n>` present, `reason: null`, `outcome: 'filed'`, title text kept), that issue 5's `reason` is still `one PR`, and that `buildDecisionJournal(dir, { includeSecurityText: true })` carries both rationale strings. Run red before the fix (the rationale strings are present today).
2. **Fix in `projectQueue`**. Add one module constant `SECURITY_CODE = /\bV-SEC-\d+/i` and a helper `namesSecurityCode(issue)` that tests the issue `title` and each string in `labels` (read via `str`/`Array.isArray`, matching the file's `isRecord`/`str` style). In `projectQueue`, `reason: redacted ? null : str(p.rationale)` with `redacted = namesSecurityCode(issue) && !opts.includeSecurityText` (destructure `opts` from the sink). The ledger branch keeps `vcode?.startsWith('V-SEC-')`; do not widen it (V-KISS-01).
   **AC**: the step-1 test passes; `bunx tsc --noEmit` clean on the touched files.
3. **Doc** (`src/references/status-page.md`). Replace the "text of a `V-SEC-*` finding stays off it" clause with the exact list: for a ledger finding whose `vcode` starts `V-SEC-`, its summary and reason; for a queue issue whose title or labels contain a `V-SEC-<n>` code, its Pareto rationale (the title stays, since it is already the public issue title). Everything is shown by `scripts/decision-journal.ts --include-security-text`, which the page never passes. Run `bun run build` so the generated trees follow.
   **AC**: `grep -c "Pareto rationale" src/references/status-page.md` on that sentence is >= 1 and the rebuilt mirrors carry it (`bun run build` leaves no diff beyond the touched trees); no sentence in the file claims all `V-SEC-*` text is withheld without the two cases.
4. **Scout Check**: improve one thing inside the diff and record it (or "code already clean").

Verification (ci-first): local typecheck of the changed files and the one focused `decision-journal.test.ts` through `with-test-lock`; the full suite is CI's job.

## Known limit
Detection is by the code named in the title or labels, as the issue specifies. An issue filed from a `V-SEC` finding whose title and labels name no code is not caught; linking through the ledger (`issue_ref` / `deferred_to_issue`) would catch it but is out of the stated acceptance criteria and is not planned here.

## Quality Gate Results
- touch_paths_declared: PASS
- schema_baseline: PASS (no schema change; one optional `labels` read on a queue entry)
- ADVISORY: data-structure axis checked at call sites: `queue.json` issue entries carry `title` and `labels?: string[]` (`scripts/lib/campaign-status/types.ts:30,44`); the rationale is read as `p.rationale` at `decision-journal.ts:229` and is the only queue text projected as `reason`.
