---
type: plan
summary: "Status page 'Your move' panel gains an 'awaiting your concept approval: N' line and one link per parked concept-approval decision"
status: archived
outcome: implemented
supersedes_adr: null
review_trigger: "on issue-close #1898"
created: 2026-12-04
last_updated: 2026-12-04
related: [documentation/plans/plan-feat-doctor-doctor-lint-for-waiver-text-and-the-status-page-awaiting-your-concep.md, documentation/reference/product-principles.md]
---

# Plan - Issue #1898

## Objective

Build S5.2 of the waiver-lint slice: a text line `awaiting your concept approval: N` in the status page's existing "Your move" panel, followed by one list row per parked decision whose `gate` is `concept-approval`, each row a link. Nothing renders at N = 0. The sibling lint (S5.1) shipped in PR #1893 and its parent is closed, so this issue is the only S5 work left.

What landed on `origin/main` (`d0ddfd7f9`) that this plan builds on: `concept_approval {issue, body_hash}` on `owner-decisions.json` rows (`scripts/lib/campaign-status/types.ts:160`, `scripts/lib/concept-approval.ts`), and `campaign-record.ts resolve` writing it for a `concept-approval` gate (`scripts/campaign-record.ts:192-216`). The parked decision itself is the count source (Q1 of the parent): `pending-decisions.json`, no new store.

Priority: the issue states Gain 2 x (11 - Effort 3) = 16, under the V-PARETO-03 floor of 30; this plan's own estimate is Gain 2, Effort 4 (nine source files, one template, one reference), Priority 14. Planning proceeds anyway because the issue was already filed and the owner explicitly approved the UI gate on 2026-12-04; V-PARETO-03 gates filing, not an owner-approved build. The orchestrator is told in the return so it can still archive the issue if it prefers.

Possible duplicate of documentation/plans/plan-feat-doctor-doctor-lint-for-waiver-text-and-the-status-page-awaiting-your-concep.md: advisory. That plan's S5.2a and S5.2b tasks are this issue's source; they were deliberately left unbuilt there and moved here, so this plan supersedes them in effect (no `supersedes:` link, since the older plan still describes S5.1).

## Touch-Paths

- `scripts/lib/campaign-status/concept-rows.ts` (new)
- `scripts/lib/campaign-status/concept-rows.test.ts` (new)
- `scripts/lib/campaign-status/types.ts`
- `scripts/lib/campaign-status/report.ts`
- `scripts/lib/campaign-status/report.test.ts`
- `scripts/lib/campaign-status/html.ts`
- `scripts/lib/campaign-status/html.test.ts`
- `scripts/lib/campaign-status/dashboard.ts`
- `scripts/lib/campaign-status/dashboard.test.ts`
- `scripts/lib/campaign-status/data.ts`
- `scripts/lib/campaign-status/data.test.ts`
- `templates/status-dashboard/index.html`
- `scripts/lib/campaign-status/dashboard-template.test.ts`
- `src/references/status-page.md`, plus all generated dist trees per `scripts/lib/build/targets.ts`

Any other test or fixture that builds a literal `StatusReport` must gain the new required field; the implementer finds them with a typecheck of the touched files and lists each as a Scope Amendment before editing it.

## Documentation Impact

- `src/references/status-page.md` § Page layout item 2 (the "Your move" description) gains the concept-approval clause and states that `on_you` still counts only `moves` (V-DOCSYNC-01). Search-before-write: no other doc describes this row; the implementer authors no new file under `documentation/` beyond the carried plan.
- `ARCHITECTURE.md`, `DESIGN.md`, `documentation/decisions/INDEX.md`: None, no boundary or design token changes. No ADR: the design below is a one-field additive change inside the status-page report, not a cross-cutting rule (Cross-Cutting Heuristic scores 0/3: one subsystem, no BLOCK V-code at stake, no approach category foreclosed).

## Critical Files

- `scripts/lib/campaign-status/report.ts`
- `scripts/lib/campaign-status/types.ts`
- `templates/status-dashboard/index.html`

## Codebase Conventions

- **One `StatusReport`, four renderers**: `report.ts` builds it once; `html.ts` (`--html`), `dashboard.ts` (text), `data.ts` (the Data dashboard's datasets) and the template read it, and nothing recomputes (`scripts/lib/campaign-status/data.ts:68`, "nothing is recomputed"). New data is an additive field on `StatusReport`, marked `Additive.` in its doc comment like its neighbours (`types.ts:407-424`).
- **Datasets are pinned**: 12 dataset ids, 12 literal `dash.loader` calls, descriptions equal to `DATASET_META` (`dashboard-template.test.ts` loader tests). A new dataset is a larger change than this slice warrants, so rows ride the existing `moves` dataset.
- **Template version**: editing `templates/status-dashboard/index.html` bumps `<meta name="bh-template-version">` (13 at base) and the `TEMPLATE_VERSION` constant in `dashboard-template.test.ts` together; derive the new value as live value + 1 at implement time, never a literal frozen here (`status-page.md` refresh rule; the plan-template counter rule).
- **Links**: only `http(s)` URLs render as links (`html.ts:24` `isHttpUrl`, `link()`); anything else is escaped text. Issue URLs come from `issueWebUrl(forgeKind, forgeHost, repo, n)` as already built in `report.ts` (`issueUrl`, used at the `buildBoard` call).
- **Pending read shape**: `PendingRead = PendingDecision[] | { error: string }` (`run-state.ts:14`); every reader treats a non-array as empty (`pendingRows`, `run-state.ts:205`). Do the same.
- **Escaping**: `html.ts` escapes through its own `escapeHtml`; the template builds DOM with `mk`/`link` and `textContent`, never `innerHTML`.
- **R-006 (`documentation/reference/product-principles.md`, active)**: status colours only on numbers and status words, plain bordered panels, no pills, no uppercase letter-spaced labels, no coloured top/left borders, no gradients, no shadows, no new panel. The row reuses the existing "your move" panel and its existing colour tokens (`--cd-move-bg`, `--cd-move-fg`).
- **Comments**: one canonical rationale per concept, no issue numbers in source comments (V-DOC-05/06).
- **Argv/invocation**: no new script, so V-ARGV-01, V-INVOKE-01 and V-CWDPIN-01 do not apply.
- **Tests**: `bun:test`, scoped, one file at a time through `with-test-lock` after the memory and load gates; CI on the pushed head is the verification of record (ci-first). The tests build a report with `{ ...fixtureReport(), concept_approvals: [...] }` instead of editing the shared fixture, so no existing expectation shifts.

## Database/API Schema Changes

No database. One additive JSON contract change, V-API-01 baseline:

1. `StatusReport` (`--json`) gains `concept_approvals: ConceptApprovalRow[]`, `ConceptApprovalRow = { id: string; issue: number; title: string; url: string | null }`. `id` is the `PD-<n>` id; `issue` is the first number in the decision's `blocks`; `title` is that issue's queue title, `''` when it is not in the queue; `url` is the first `http(s)` URL found in the decision's `evidence`, else the issue's forge URL, else `null`. Existing keys keep their meaning and order; a consumer ignoring unknown keys is unaffected.
2. The `moves` dataset (`moves.json`, `data/team/status-rows/moves`) gains rows only when `concept_approvals` is non-empty: first `{ text: "awaiting your concept approval: N", url: null, ref: null, kind: "concept_head" }`, then one `{ text: "#<issue> <title>", url, ref: <issue>, kind: "concept" }` per row. Rows without `kind` are unchanged byte for byte.
3. `report.moves` and `stage_counts.on_you` are unchanged: `on_you` stays `moves.length`.

No config key is added, so V-CONFIG-02 and V-CONFIG-03 are untouched.

## UI Interpretation Gate

Owner approval: `owner-decisions.json`, 2026-12-04, "#1898 waiver status row S5.2 UI gate → Approve (owner, decide round 2026-12-04)", refs `[1898]` (the orchestrator called it "decision 122" counting from 1; it is index 121 counting from 0). The gate is approved, so the plan frontmatter carries `ui_gate: approved` and the plan does not block on `ui_pending_approval`.

### Owner said

> "Status page: show "awaiting your concept approval: N", with the design cards one tap away."

### I interpreted

```
 Your move                                   (existing panel, existing styling)
 +--------------------------------------------------------------+
 | 1. Merge #12 ...                       (existing moves, kept)|
 | awaiting your concept approval: 2                            |
 |     #1402  route flags binding at dispatch      [link]       |
 |     #1403  <other issue>                        [link]       |
 +--------------------------------------------------------------+
```

A text line with a number, then one row per parked concept decision, each a link. The count line and rows are unnumbered (the existing moves keep their numbers). R-006 holds: no pill, no uppercase label, no coloured border, no new panel; only the panel's existing colour applies. Hidden when N is 0, and "Nothing is waiting on you." then reads exactly as today.

### Open ambiguities

- **Link target** (resolved, assumed): `.blackhole/designs/` is gitignored and has no URL, so a row links to an `http(s)` URL in the decision's `evidence` line when one exists (the staged ADR or PR link once carried), otherwise to the issue page. No new field or store. If the owner wants a dedicated design link, that is a follow-up adding an evidence-URL field to `park`.
- **Double listing** (resolved, assumed): a parked issue is blocked with `awaiting-owner-on-return`, so the board already shows it as an owner gate and `moves` already carries a generic "answer the parked decision" row for it. The concept line is an additional, narrower count and does not remove that row; removing it would change `on_you` and the board's "on you" card.
- The row is page-only; the decide-round card text is unchanged (the card is the question itself).

## Design (Design Track, inline)

### Requirements Framing

Show how many concept approvals the owner owes and let them open each one in one tap, inside the existing panel, with no new store, no new dataset and no regression of `on_you`. Source: the issue body, the owner-approved wireframe above, and route `needs_design: true, ui: true, plan_mode: full`.

### Options + Trade-off Matrix

| Option | Complexity | Risk | Reversibility | Consistency with existing pattern |
|---|---|---|---|---|
| O1: additive `concept_approvals` field; rows ride the `moves` dataset with a `kind` key; small template tweak (chosen) | Low | Low | High (one field, one `kind` branch) | High: same single-report fan-out as every other panel |
| O2: a 13th dataset `concepts` with its own loader, draw and panel markup | High (registry, `DATASET_META`, 13 loaders, test pins, new markup) | Medium | Medium | Medium, and edges toward a new panel R-006 rules out |
| O3: fold the rows into `report.moves` | Low | High: `on_you` becomes `moves.length` including non-moves, inflating the header count and board card | Low | Low, breaks the `on_you` definition at `types.ts:409` |
| O4: relabel the existing owner-gate rows of parked concept issues | Low | Medium: loses the count line and the links, and merges two kinds of wait | High | Medium |

ADR citation check: no ADR is cited as decisive evidence (the parent's ADR work is the dispatch gate, not this row), so there is no amendment to acknowledge.

### Adversarial Evaluation

Not run. `autonomy.design_autonomy` is unset in `.blackhole/config.json` (only `autonomy.mode: full`), so `scripts/design-aggregate.ts` cannot produce a verdict and blind-critic spawns would feed nothing. The design is a single-field additive change on a surface the owner already approved by wireframe; the strongest case for the alternative (O2, a dedicated dataset: cleaner data model, one source per dataset) loses because it adds a dataset, a loader and a panel for a row that fits `{text, url, ref}`. This is stated as reasoning, not as a verdict: the orchestrator holds the design approval under `autonomy.mode: full`.

### Component Decomposition

N/A: single-component design. One new pure module `concept-rows.ts` (build rows, head text, link choice) consumed by the existing four renderers; no new boundary.

### Design Principles Validation

| Axis | Score | Note |
|---|---|---|
| SRP | ✓ | `concept-rows.ts` only derives rows; renderers only format them |
| DRY | ✓ | Head text built once (`conceptHeadText`) and used by html, text and data |
| KISS | ✓ | One additive field, no new dataset or panel |
| YAGNI | ✓ | No design-link field, no config key, no decide-card change |
| Pattern (additive report field) | ✓ | Same shape as `pending_decisions`, `budget`, `run` |

### Refactoring Impact Analysis

| Consumer | Classification | Note |
|---|---|---|
| `scripts/lib/campaign-status/report.ts` (producer) | BREAKING until updated | New required field must be set in `buildStatusReport`'s return |
| `scripts/lib/campaign-status/html.ts` movesSection | TRANSPARENT then updated | Renders the new rows |
| `scripts/lib/campaign-status/dashboard.ts` renderViewSection / `DashboardView` | TRANSPARENT then updated | `DashboardView` is a `Pick` of `StatusReport` (`dashboard.ts:324`); the key is added to it |
| `scripts/lib/campaign-status/data.ts` buildStatusData | TRANSPARENT then updated | Appends rows to `moves` (`data.ts:79`) |
| `templates/status-dashboard/index.html` moves draw | TRANSPARENT | Rows lacking `kind` render as before; `kind` rows get a class |
| Tests building a literal `StatusReport` | BREAKING until updated | Found by typecheck; listed as Scope Amendments |
| `--json` consumers, ArtifactData `moves` store | TRANSPARENT | Additive key and extra rows; a stale published template renders the rows as plain numbered list items until refreshed |

### Assumption Audit

- ✓ `concept-approval` is a free `gate` string on `PendingDecision` (`pending-decisions.ts:34`), and `decision-parking.md` lists it among the gate values.
- ✓ `blocks[0]` is the blocked issue (`campaign-record.ts:202-210` resolves the same way, preferring the block whose route needs design or brainstorm).
- ~ Contestable: one row per decision shows only the first blocked issue; a concept decision blocking several issues lists one. Acceptable: a concept decision is parked for the one issue whose concept is asked.
- ~ Contestable: an unstyled count line in a numbered `<ol>` needs `list-style: none` on two classes; a nested list would be cleaner but doubles the template change.
- ◐ Blind spot: a stale published template (version below current) draws the new rows as numbered items; the `status_page` launch row already offers "Refresh template" when behind, so no extra handling.
- ✓ Parked concept issues already appear as generic owner-gate moves; the double listing is intended and tested.

### Gate

status: blocked  <!-- design_autonomy unset: no design-aggregate verdict was computed; approval delegated to the orchestrator under autonomy.mode full, no approval wait requested -->

### What the owner needs to decide (R-003 executive summary)

- **Question**: none outstanding. The UI was approved on 2026-12-04; the only open choices (link target, double listing) are assumed above and reversible in one task.
- **Why it matters**: this is the last unbuilt part of the waiver-visibility work; without it the owner sees owed concept approvals only inside the generic "answer the parked decision" rows.
- **Evidence**: wireframe above; `types.ts:407-412`; `board.ts` `buildMoves`; `html.ts:108-112`; `data.ts:79`.
- **Recommendation**: build as designed (O1); revisit a dedicated design-link field only if the issue-page fallback proves unhelpful.

## Dependency Blast-Radius

| Consumer | Classification | Note | verification |
|---|---|---|---|
| `report.ts` | BREAKING | sets the new field | reasoned: the typecheck of `StatusReport` fails until it is set, so a miss is loud |
| `html.ts` | TRANSPARENT | movesSection extended | reasoned: `html.test.ts` asserts the order and content of the panel; the new test pins both states |
| `dashboard.ts` | TRANSPARENT | text view extended | reasoned: `dashboard.test.ts` covers the "Your move" lines |
| `data.ts` + template | TRANSPARENT | `moves` rows and one draw branch | reasoned: `dashboard-template.test.ts` and `data.test.ts` pin dataset shape and template version; the implementer's post-change run of these is the V-INT-05 proof |
| `--json` / store consumers | TRANSPARENT | additive | reasoned: no reader requires a closed key set |

## Execution Strategy & Stop Conditions

- One PR, touching only the Touch-Paths. If a task needs a path outside them, stop and add a Scope Amendment line first; never widen silently.
- If a red test written in S5.2a passes before the production change lands, stop and rewrite the test: it is unfalsifiable (V-TEST-11, V-UNFALSIFIABLE-01). The head-text test must fail with the `concept_approvals` wiring removed.
- If `stage_counts.on_you` differs from `moves.length` after the change, revert the report wiring and re-read `buildMoves`; the count must not move.
- If the rendered panel needs a new `<section>`, `<h2>`, pill, uppercase transform or coloured border to look right, stop: that violates R-006 and the owner-approved wireframe; return blocked naming the element.
- If `bun run build` leaves a diff on its second run, halt and fix the source, never a generated tree.
- If `MemAvailable` is below 2500 MB or the 1-minute load per core is above 2.0 before any build or focused test, wait 60 s and re-check; if still below the floor after 30 minutes, return blocked naming the floor.
- If a stale-template reader is found to hide the "Nothing is waiting on you." message wrongly, stop and file a follow-up issue rather than widening this PR.

## Task Breakdown

- [ ] **S5.2.0 Baseline**: the focused specs for the files this slice changes are green on the plan base before any edit. — **AC**: the CI run on `d0ddfd7f9` (job names and pass state) is quoted as the baseline; no local suite is run (ci-first); at most one focused spec through `with-test-lock` after the memory and load gates, counts quoted.
- [ ] **S5.2a Failing tests first**: add `concept-rows.test.ts` (rows from two `concept-approval` decisions plus one other gate; `evidence` URL wins, issue URL is the fallback, a non-http `evidence` is ignored, a decision with empty `blocks` is skipped, a non-array pending read gives `[]`), and extend `html.test.ts`, `dashboard.test.ts`, `data.test.ts`, `report.test.ts` with `{ ...fixtureReport(), concept_approvals: [...] }` cases. — **AC**: before production code lands, each new test fails for its stated reason (missing module or missing text), quoted from the CI red run; the zero-case tests are green already.
- [ ] **S5.2b Row builder**: `concept-rows.ts` exports `ConceptApprovalRow`, `conceptApprovalRows(pending, { titleOf, issueUrl })` and `conceptHeadText(n)` returning exactly `awaiting your concept approval: <n>`. — **AC**: `concept-rows.test.ts` green: two decisions give two rows in pending-file order and head text `awaiting your concept approval: 2`; zero decisions give `[]`; deleting the `gate === 'concept-approval'` filter turns the other-gate test red.
- [ ] **S5.2c Report wiring**: `types.ts` gains `concept_approvals` (doc-commented `Additive.`); `report.ts` sets it from `input.pending` using the `issueWebUrl` closure and queue titles. — **AC**: `report.test.ts` shows `concept_approvals` has two rows for the two-decision input and `stage_counts.on_you === moves.length` in the same report; typecheck of the touched files is clean.
- [ ] **S5.2d Renderers**: `html.ts` movesSection appends `<p>awaiting your concept approval: N</p>` and a list of links after the moves, and shows "Nothing is waiting on you." only when `moves` and `concept_approvals` are both empty; `dashboard.ts` prints the head line and `- #N title` lines under `### Your move` and `DashboardView` gains the key; `data.ts` appends the `kind` rows to `moves`. — **AC**: tests assert the exact text `awaiting your concept approval: 2` and exactly two anchors with the expected hrefs in `--html`; the same text in the text view; `moves.json` ends with one `concept_head` row and two `concept` rows; with zero decisions none of these appear and the three outputs are byte-identical to the pre-change output; the rendered HTML has no new `<section>`/`<h2>`, no `pill`, no `text-transform: uppercase` for the row.
- [ ] **S5.2e Template**: the `moves` draw adds a class per `kind` and two CSS rules (`list-style: none`, indent) using existing tokens; `bh-template-version` and `TEMPLATE_VERSION` both bumped to live value + 1. — **AC**: `dashboard-template.test.ts` green with the marker equal to the constant; the 12-loader and description tests unchanged and green; a draw test over a `moves` store with a `concept_head` row yields an unnumbered `li` with no link and the `concept` rows yield links.
- [ ] **S5.2f Docs**: `src/references/status-page.md` Page layout item 2 states the line, the rows, the link rule and that `on_you` is unchanged. — **AC**: the clause is present in the file; V-DOCSYNC-01 holds in review.
- [ ] **S5.2g Coverage and build**: no config block is added; run `bun run build` once, then a second time. — **AC**: the second run leaves no diff; CI `verify` shows V-CONFIG-03 and V-DOCHEALTH ok on the pushed head, job names quoted.
- [ ] **Scout Check**: improve one thing inside the diff and write the Improvement Record. — **AC**: a one-line record, or "code already clean", in the completion evidence.

## Sprint Contract

Done when: the status page, text view and Data dashboard show `awaiting your concept approval: N` plus N links when N is above zero and show nothing new at zero; `on_you` is unchanged; no pill, uppercase label, coloured border or new panel is added (R-006, V-RULE-01); the template version is bumped with its test constant; the reference is updated; generated trees are rebuilt with a clean second run; and CI is green on the pushed head.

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
