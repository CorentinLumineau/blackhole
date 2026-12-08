---
type: plan
summary: "Plan for the status page Decisions panel below the board, the board-card decision counts and the R-006 amendment (ADR-083 slice 2)"
status: archived
outcome: implemented
review_trigger: "on issue-close #2059"
created: 2026-12-08
last_updated: 2026-12-08
related:
  - documentation/decisions/ADR-083-shared-decision-record-contract.md
  - documentation/plans/plan-journal-de-d-cisions-consultable.md
  - documentation/plans/plan-status-dashboard-the-pending-count-drawing-is-empty-when-no-decision-is-parked-s.md
---

# Plan - Issue #2059

## Objective

Render the read-time decision journal (slice 1, `buildDecisionJournal` in `scripts/lib/decision-journal.ts`, merged as #2063) on the campaign status page: a Decisions panel below the stage board and an `N decisions` link on each board card, replacing the "Your decisions" list (ADR-083 D7, slice 2). Pareto gain 7, effort 5, priority 42 (>= 30). No new store and no write path: the page only reads.

The owner approved the layout on 2026-12-08 (ADR-083 § Status, issue Context), so no UI Interpretation Gate is emitted (`ui_gate: null`); the mockup is the ADR's D7 text. R-006 is amended by this issue (see Task 8).

Two renderers show the page and both change: the Data dashboard (`templates/status-dashboard/index.html`, fed by `data.ts` datasets, interactive) and the script-free `--html` page (`html.ts`, no JS, `status-page.md` § Page layout item 4). The Data dashboard carries the filters; `--html` renders the default view with native `<details>` for "show more" (it ships no script, so it has no kind or issue filters: YAGNI, and it says so on the page).

## Touch-Paths
- `scripts/lib/campaign-status/**` (the issue's own glob: types, report, data, html, dashboard, data-fixture, their tests, the template test, and a new decision-rows module with its test)
- `scripts/campaign-status.ts` (builds the journal once and passes it to the report builder; never passes the security-text option)
- `templates/status-dashboard/index.html`
- `src/references/status-page.md`
- `src/references/coordinator-dashboard.md` (extension beyond the issue's list: it names "Your decisions" at two lines, and a stale doc is a blocking defect; one-line edits)
- `documentation/reference/product-principles.md` (R-006 amendment)
- plus all generated dist trees per scripts/lib/build/targets.ts (the template and src/references compile into them; never hand-edit)

## Documentation Impact
- `src/references/status-page.md`: Page layout (Decisions panel below the board, "Your decisions" gone, route hidden, archives never loaded by the page), "What the orchestrator records" table (rename the "Your decisions" row to "Owner decisions (journal source)"), and the visibility statement (Task 7).
- `src/references/coordinator-dashboard.md`: the two "Your decisions" mentions.
- `documentation/reference/product-principles.md`: R-006 and `rulings_revision`.
- `documentation/decisions/ADR-083-...md` needs no edit (the plan implements it as written; its Refactoring Impact table already lists `dashboard.ts` as DEPRECATION).
- Search-before-write: no new `documentation/` file is created beyond the staged plan body.
- Ruling check (`documentation/reference/product-principles.md`, `rulings_revision: 8`): `rulings_checked_at: 8`; one conflict, R-006 (active) orders decisions last and so conflicts with the panel's position; `suggested_disposition: amend` (the amendment is Task 8 and the owner approved the layout on 2026-12-08).

## Critical Files
- `scripts/lib/decision-journal.ts` (consumed read-only; its exported signatures do not change)
- `scripts/lib/campaign-status/record.ts` (the owner-decisions reader stays: another consumer and the journal use it)
- `scripts/lib/concept-approval.ts` (V-AUTO-03 gate reads owner-decisions.json; must stay untouched)
- `scripts/campaign-record.ts` (writer; must stay untouched)
- `templates/status-dashboard/index.html`
- `scripts/lib/campaign-status/data.ts`

## Codebase Conventions
- Report fields are additive and built pure in `buildStatusReport` (`report.ts:330`); disk reads happen in `scripts/campaign-status.ts` (`readPending`, `readDecisions` pattern at line ~302). The journal is read there and passed in as `input.decisionJournal`, so `report.ts` stays pure.
- Datasets are derived only from `StatusReport` in `buildStatusData` (`data.ts`); the 12 dataset ids in `STATUS_DATASET_IDS` stay 12 (a literal-12 loader test exists in `dashboard-template.test.ts`). The `decisions` dataset is reshaped, not added.
- Every dataset row field the template reads must be an emitted column, and loader description text must equal `DATASET_META[id].description` (template tests).
- Template writes values with `textContent` only (no `innerHTML`, no inline handlers), links http(s) or in-page hash only, colours via tokens, no pills, gradients, uppercase spaced labels, emoji (R-006). Testable template logic lives between `/* bh-...:start */` / `end` markers and tests run it with `new Function` (pattern: `bh-stale`, `bh-loaders`).
- `html.ts`: every value goes through `escapeHtml`; no script.
- Template version marker `bh-template-version` is bumped with any panel change (14 -> 15, and `TEMPLATE_VERSION` in `dashboard-template.test.ts`).
- No hand-written comment archaeology (V-DOC-06); one canonical rationale per concept (V-DOC-05).

## Database/API Schema Changes

`StatusReport` (`--json`, additive plus one retype) and the `decisions` dataset change. Baseline:

- `StatusReport.decisions`: was `OwnerDecision[]` (`{date, text, ...}`, newest first); becomes `DecisionRow[]`, newest first:
  `{ id, kind, at, actor, issues: number[], prs: number[], text, reason: string|null, outcome: string|null }`. `source` and `pareto` are dropped from the page row (the page links nothing back to stores).
- New `StatusReport.decisions_skipped: number` (the journal's `skipped` count; drawn as a one-line note only when > 0).
- `decisions` dataset columns: `id, kind, at, actor, issues (comma-joined string), prs (comma-joined), text, reason, outcome`. Cap: newest `DECISION_ROWS_CAP = 200` non-route rows plus newest `ROUTE_ROWS_CAP = 100` route rows, merged newest first, `text` and `reason` cut at 300 chars (a dataset document has a size ceiling, see `data.test.ts` heavy-row test). Owner text is untrusted: no field is rendered unescaped.
- `board` dataset gains column `decisions: number` (count of that issue's non-route records; 0 when none). Route records are excluded from the count so the link target (default view hides route) shows exactly N rows.
- `--include-security-text` is never passed; `buildDecisionJournal(campaignDir)` is called with no `includeSecurityText` and no `includeArchives` (archives load only through `scripts/decision-journal.ts --include-archives`, on demand).
- `DATASET_META.decisions.description` and the matching template loader description change together (e.g. `Decision journal: owner, parked, Pareto, route and implementation records`).
- No change to `owner-decisions.json`, `pending-decisions.json`, ledger, queue shapes, or `doc-contract` files.

## Threat Model

Trigger: owner/orchestrator free text from stores is rendered into a published page (XSS), and V-SEC finding text could leak onto a shared page.

| STRIDE | Threat | Severity | Mitigation | Status |
|---|---|---|---|---|
| Spoofing | A record claims `actor: owner` | Low | Actor is shown as recorded; the page is read-only | Accepted Risk |
| Tampering | Stored text contains `<script>alert(1)</script>` or an `onerror` attribute | High | `escapeHtml` on every field in `html.ts`; `textContent` only in the template (existing template test forbids `innerHTML`); tests render the payload and assert it appears as text only (V-SEC-04) | Mitigated |
| Repudiation | Journal row edited at the store | Low | Rows are read-time projections of one-home stores; no write path added | Accepted Risk |
| Information Disclosure | A `V-SEC-*` finding's summary or reason shows on the page | High | Journal built without `includeSecurityText` (slice 1 omits the text); test with a fixture `V-SEC-*` finding asserts summary and reason absent from `renderStatusHtml` output and every dataset; `status-page.md` states page visibility is the publishing platform's, not a repo control | Mitigated |
| Denial of Service | Thousands of records bloat a dataset document | Medium | Row caps and 300-char cut (above); `skipped` is a count, never thrown | Mitigated |
| Elevation of Privilege | Hash or filter value reaches a URL or DOM sink | Medium | Filter values are matched against the closed kind list and parsed as integers; never concatenated into markup or href except `#decisions?...` built from those validated values | Mitigated |

## Dependency Blast-Radius

Interfaces changed: `StatusReport.decisions` (retype), `board` dataset columns, `decisions` dataset columns, `buildStatusReport` input (`decisions` input replaced by `decisionJournal`).

| Consumer | Classification | Note | verification |
|---|---|---|---|
| `scripts/lib/campaign-status/dashboard.ts:351` | BREAKING | reads `view.decisions` as `{date,text}`; rewritten in Task 5 | reasoned: edited in this plan |
| `scripts/lib/campaign-status/html.ts:163` | BREAKING | `decisionsSection`; rewritten in Task 4 | reasoned: edited in this plan |
| `scripts/lib/campaign-status/data.ts` (`buildStatusData`) | BREAKING | `decisions` dataset; rewritten in Task 3 | reasoned: edited in this plan |
| `templates/status-dashboard/index.html:152,452` | BREAKING | `decisions` drawing; rewritten in Task 6 | reasoned: edited in this plan |
| `scripts/lib/campaign-status/data.test.ts:54,230`, `report.test.ts`, `html.test.ts:416`, `data-fixture.ts:37` | BREAKING | fixtures and expectations use the old shape; updated in the same tasks | reasoned: edited in this plan |
| `scripts/campaign-status.ts:153` (`decisions,` input) | BREAKING | passes `readDecisions` result; replaced by the journal | reasoned: edited in this plan |
| `scripts/apply-owner-approval.ts:74`, `scripts/lib/owner-approval.ts` | TRANSPARENT | call `readDecisions` directly, not the report | executed: `bun test scripts/apply-owner-approval.test.ts scripts/lib/owner-approval.test.ts` -> run on the plan base before editing (record the baseline in Task 1) |
| `scripts/lib/concept-approval.ts`, `scripts/campaign-record.ts` | TRANSPARENT | untouched; `git diff --stat main -- these` must be empty | executed: `git diff --stat main -- scripts/lib/concept-approval.ts scripts/campaign-record.ts` -> empty |

Implementer must also `grep -rn "\.decisions\b" scripts --include=*.ts` after the edit and classify any consumer this table missed.

## Execution Strategy & Stop Conditions
- If hash navigation (`#decisions?kind=route&issue=12`) does not update the panel inside the published artifact iframe during the visual check, then switch the kind links, card links and "show more" to click handlers that set in-memory state and mirror it to the hash only as a convenience; do not ship links that do nothing.
- If the rendered `decisions` dataset row for a fixture exceeds the size ceiling asserted in `data.test.ts`, then lower the caps in `decision-rows.ts`; never drop the cap.
- If `git diff --stat main -- scripts/lib/concept-approval.ts scripts/campaign-record.ts scripts/lib/decision-journal.ts` is non-empty, then revert those edits and halt: the slice is read-only over slice 1.
- If any test output shows `includeSecurityText` set anywhere under `scripts/lib/campaign-status/` or `scripts/campaign-status.ts`, then abort and remove it; the V-SEC text must never reach the page.
- If a template test reports a missing emitted column, then add the column to the dataset (and fixture) rather than weakening the test.
- If `bun run verify` reports a content-gate budget breach on `index.html`, `html.ts` or `status-page.md`, then stop and split the panel logic into a new module or file rather than raising the ceiling.

## UI note (no gate)
Layout of the Decisions panel, top to bottom: heading `Decisions` with the visible count; kind links `all`, `owner`, `parked`, `pareto`, `route`, `impl` (the active one is plain text with `aria-current`); an issue filter (labelled number input plus an Apply button, and a `clear` link when set); the list, newest first, each row `<date> <kind> <actor> #issues <text> -- <reason> [outcome]`; "Show more" button (10 rows, +20 per click) at the end; one-line `N records skipped` note when `decisions_skipped > 0`. Empty state: `No decision recorded yet.` Pale panel, small radius, bordered rows, colour only on outcome words. Board card: second line `N decisions` (`1 decision`) as an in-page link to `#decisions?issue=<ref>`, absent at 0.

## Task Breakdown
- [ ] **1. TDD baseline**: with `with-test-lock`, run only `scripts/lib/campaign-status/*.test.ts`, `scripts/lib/decision-journal.test.ts` and the two owner-approval tests; no full suite (CI-first). — **AC**: pass/fail counts of those files quoted; the blast-radius `executed:` row filled with that result.
- [ ] **2. `decision-rows.ts` (new) with tests first**: pure `toDecisionRows(journal)` mapping `DecisionRecord` to `DecisionRow` (fields above, `text`/`reason` cut at 300), `capDecisionRows(rows)` (200 non-route + 100 route, newest first), `decisionCountsByIssue(rows)` (non-route only). Reuse `buildDecisionJournal`/`filterRecords` types; no re-read of any store (V-INT-02). — **AC**: `bun test scripts/lib/campaign-status/decision-rows.test.ts` red before, green after, covering: route excluded from counts, cap boundaries (200/201 non-route, 100/101 route), 300-char cut, a record with two issues counts for both.
- [ ] **3. Report and datasets**: `types.ts` (`DecisionRow`, retype `StatusReport.decisions`, add `decisions_skipped`), `report.ts` (input `decisionJournal`, replace `decisions: newestFirst(...)`, drop the now-unused import if unused), `campaign-status.ts` (one `buildDecisionJournal(campaignDir)` call, no options), `data.ts` (`decisions` dataset, `board.decisions`, `DATASET_META.decisions.description`), `data-fixture.ts` (fixture journal with one record per kind incl. a route record). — **AC**: `report.test.ts`, `data.test.ts` green; `buildStatusData(fixture).decisions` equals the capped rows; each board row has a numeric `decisions`; `grep -rn "includeSecurityText" scripts/lib/campaign-status scripts/campaign-status.ts` returns nothing.
- [ ] **4. `--html` page**: `html.ts` replaces `decisionsSection` with `decisionsPanel`, placed immediately after `boardSection` in `renderStatusHtml`; default view = non-route rows, first 10 visible, the rest in a native `<details>` "N more"; a line stating that kind and issue filters need the Data dashboard; board cards show `N decisions` text (no link target without JS: anchor `#decisions` in-page). All fields via `escapeHtml`. — **AC**: `html.test.ts` asserts (a) heading order `... Stage board, Decisions, Workstreams ...` and no `Your decisions` substring in output, (b) no route record text in default output, (c) a record with text `<script>alert(1)</script>` renders as `&lt;script&gt;alert(1)&lt;/script&gt;` and the raw tag is absent, (d) a `V-SEC-*` fixture finding's summary and reason strings are absent from the output, (e) a card with records shows `2 decisions`.
- [ ] **5. Markdown dashboard**: `dashboard.ts` replaces the `### Your decisions` block (line ~351) with `### Decisions` from the journal rows (non-route, `DECISIONS_SHOWN`), same overflow line. — **AC**: existing dashboard test updated and green; output contains no `Your decisions`.
- [ ] **6. Data dashboard template**: in `index.html`: rename the pending panel heading (line 104) to `Decisions waiting for you` (the literal `Your decisions` string must appear nowhere in the file); move the `#decisions` panel out of `.cd-three` to directly below `<section id="board">` and above `#streams`; add the kind links, issue filter, show-more, and the `N decisions` link on board cards (draw from `board.decisions`, link `#decisions?issue=<ref>`); put the pure view function `bhDecisionView(rows, {kind, issue, limit})` between `/* bh-decisions:start */` and `/* bh-decisions:end */` (route rows only when `kind === 'route'`; kind `all` = every non-route kind; issue filter on `issues`); bump `bh-template-version` to 15 and `TEMPLATE_VERSION`; update the loader description. All DOM writes via `textContent`; hash parsed with `URLSearchParams` against the closed kind list and an integer issue. — **AC**: `dashboard-template.test.ts` green including new tests that run `bhDecisionView` via `new Function`: default hides `route`, `kind: 'route'` returns only route rows, `issue: 12` returns only that issue's rows, `limit` slices, newest-first preserved; template contains no `Your decisions`; kinds links are exactly `all, owner, parked, pareto, route, impl`; existing "no innerHTML / no pills / token colours / contrast 4.5:1 / data-source columns exist" tests stay green; section order test lists `board` before `decisions` before `streams`.
- [ ] **7. Docs**: `status-page.md` Page layout item 5 and the section list (Decisions panel below the board; newest first; route hidden unless filtered; archives never loaded by the page, on demand through `scripts/decision-journal.ts --include-archives`; `--html` has the default view only), the "What the orchestrator records" row rename, and an explicit sentence: the page never passes `--include-security-text`, and who can see the published page is the publishing platform's access control, not a repo control. `coordinator-dashboard.md` lines 141 and 157 updated. — **AC**: `grep -n "Your decisions" src/references/status-page.md src/references/coordinator-dashboard.md` returns only the intentionally renamed historical mention (none expected); `grep -n "include-security-text" src/references/status-page.md` matches; `bun run scripts/check-docs-currency` equivalent via `bun run verify` clean for those files (CI).
- [ ] **8. R-006 amendment**: in `documentation/reference/product-principles.md` R-006 Interpretation, change the order to: header, "Your move" beside "Blocking the run", five-column stage board, the Decisions panel, workstreams, then scope and config; add a dated line `Amended 2026-12-08 (issue #2059): ...` citing ADR-083 D7 and the owner approval; set `rulings_revision: 9` (live value 8 + 1, re-read at implement time) and `last_updated` to the implement date; keep the visual rules sentence unchanged. — **AC**: frontmatter `rulings_revision` equals the base value plus 1 (re-derive from the live file); R-006 text names the new order; `bun run scripts/generate-doc-index.ts --check` passes.
- [ ] **9. Visual evidence (V-VIS-01) and verify**: render the fixture to a local HTML (`bun run scripts/campaign-status.ts --html` against a fixture campaign dir, and the Data template via the fixture datasets) and capture screenshots of the Decisions panel (default, `route` filter active, one issue filtered) and a board card with `N decisions`; embed them or `unavailable: <reason>` in the PR `## Proof`. Run lint/typecheck on touched files and the focused test files only; push and let CI run the suite. — **AC**: screenshots (or an explicit `unavailable:` reason) listed under the PR body `## Proof`; CI job names and statuses quoted as evidence.

Never freeze a `scripts/lib/build/facts.ts` value as a literal in an AC: if `bh-template-version` is mirrored in a facts table, re-derive it from the live template at implement time.

## Sprint Contract
All nine tasks above carry their own AC. The blanket definition of done for any task without a narrower AC: focused tests for touched files pass, lint and typecheck of the touched files are clean, CI on the pushed head is green. Issue AC mapping: panel, kind links, issue filter, show more, no "Your decisions" -> tasks 4 and 6; route hidden unless filtered -> tasks 4 and 6; `N decisions` card link -> tasks 3, 4, 6; escaping -> tasks 4 and 6 (V-SEC-04); no security text and visibility statement -> tasks 3, 4, 7; R-006 and visual evidence -> tasks 8 and 9.

## Quality Gate Results
| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | PASS |
| `ac_mapping` | PASS |
| `critical_files_exist` | PASS |
| `mitigation_concrete` | PASS |
| `plan_over_budget` | PASS |
