---
type: adr
summary: "One decision-record contract shared by mercure and blackhole: a record shape and kind enum published as a decision_record section of the doc contract each plugin already ships; blackhole projects its existing decision stores into it at read time, with no new store, for a status-page Decisions panel and board-card counts; three follow-up slices (D7 amended 2026-12-29: static --html uses plain #decisions anchors after hosted page retirement)"
status: accepted
review_trigger: "on ADR acceptance"
created: 2026-12-08
last_updated: 2026-12-29
related:
  - documentation/decisions/ADR-012-shared-artifact-substrate.md
  - documentation/decisions/ADR-052-campaign-dashboard-state.md
  - documentation/decisions/ADR-059-park-owner-decisions-by-default.md
  - documentation/decisions/ADR-077-doc-contract-resolved-per-campaign.md
  - documentation/reference/decision-log.md
  - documentation/reference/product-principles.md
---

# ADR-083: Shared decision-record contract and read-time decision journal

## Status

accepted (2026-12-08, issue #2046). The owner approved the concept (PD-40) and the surface
mockup on 2026-12-08. The Design Track aggregate (`scripts/design-aggregate.ts`) returned
`ready` with Option A as the winner under all three scorers (see § Gate).

## Context

The "why" behind a campaign decision is spread across seven places, each with its own writer
and shape. None of them can be searched as one list:

| Store | What it holds | Writer | Readers that depend on its shape |
|---|---|---|---|
| `.blackhole/owner-decisions.json` | owner answers, scope and priority instructions, concept approvals | `scripts/campaign-record.ts decision\|resolve` | `scripts/lib/concept-approval.ts:29` (V-AUTO-03 dispatch gate, BLOCK), `scripts/lib/campaign-status/record.ts:93` (`readDecisions`) |
| `.blackhole/pending-decisions.json` | parked owner questions | `campaign-record.ts park` | `scripts/lib/campaign-status/pending-decisions.ts` |
| `findings-ledger.json` `routing_decisions[]` | route records (flags, confidence, rationale) | orchestrator from router returns | `scripts/lib/record-route.ts`, `scripts/lib/route-artifacts.ts` |
| `findings-ledger.json` `findings[]` | Pareto gain/effort on findings, `deferred` / `not-worth` outcomes with `reason` | orchestrator | ledger checks (V-LEDGER-01, V-DEFER-01) |
| `queue.json` `issues[].pareto` | filed-issue Pareto score and rationale | orchestrator | wave scheduling, status page |
| `config.json` `campaign_scope.entries` | scope arbitration (`in`, `parked`, `deferred`, `blocked-upstream`, `out`, with `reason`) | `campaign-record.ts scope` | status page scope section |
| `documentation/reference/decision-log.md` | implementation decision records (root-cause, approach, reuse, refactor, improvement) | orchestrator via `scripts/decision-log-append.ts:155` (ADR-012 E4) | doc-health `decision_log_silent_prs` |

Mercure's documentation framework (read 2026-12-08 at the mercure checkout) already provides
the lifecycle frontmatter schema and doc types (`mercure-plugin/rules/mercure-doc-governance.md`
§ Lifecycle Frontmatter Schema), the ADR template with frontmatter
(`mercure-plugin/templates/adr-template.md`), the ADR and decisions-INDEX conventions, and a
machine-readable contract for consuming plugins (`mercure-plugin/schemas/doc-contract.json`).
Blackhole resolves a doc contract per campaign under ADR-077, but its loader does not read that
file today (see D3). It also defines the Hard Choice Decision
Record format (Context, Alternatives, Choice, Rationale, Confidence:
`mercure-plugin/rules/references/hard-choice-protocol.md`,
`skills/x-implement/references/approach-verification.md`). Mercure does not persist those
records: they live in chat or a PR body and are lost. It has no decision log, no record kind
enum and no search.

## Requirements Framing

From the issue body, the owner clarification of 2026-12-08 and route revision 3
(`needs_design`, `docs_impact`, `security_review_required`):

1. One record shape and one kind enum covering owner decisions, parked decisions, Pareto
   arbitrations (filed, deferred, parked, not-worth, with gain, effort and reason), routes and
   implementation decision records.
2. Shared by mercure and blackhole: one contract, not a blackhole-only format. Mercure-side
   changes are filed on the mercure repo.
3. Searchable and filterable by kind, issue, PR, actor, date and text.
4. Surfaced on the status page: a Decisions panel below the board and a count link on each
   board card. Route records are hidden unless filtered; archives are shown on demand.
5. No existing reader may break. The V-AUTO-03 concept-approval gate reads
   `owner-decisions.json` and fails closed.
6. The single-writer invariant holds (`.claude/rules/blackhole-state.md` § Single-writer invariant).
7. This slice is docs only. The implementation ships in three follow-up issues.

## Decision

**D1. The record shape.** A decision record is one JSON object:

| Field | Type | Required | Meaning |
|---|---|---|---|
| `id` | string | yes | Stable, derived from the source: `<kind>:<native id>` (for example `owner:PD-40`, `route:R-00315`, `pareto:F-01234`, `impl:2044#1`). A source row without a native id uses `<file>#<row index>` |
| `kind` | enum (D2) | yes | Record kind |
| `at` | ISO 8601 date or datetime | yes | When the decision was made |
| `actor` | string | yes | `owner`, `orchestrator`, `router`, `planner`, `implementer`, `reviewer`, `hunter`, or `mercure:<skill>` |
| `repo` | string | yes | `owner/name` of the repo the decision belongs to |
| `refs` | `{issues: number[], prs: number[]}` | yes | Linked issues and PRs, possibly empty |
| `text` | string | yes | The decision in one line |
| `reason` | string or null | yes | The why, verbatim from the source |
| `outcome` | string or null | yes | Kind-specific outcome (D2) |
| `pareto` | `{gain, effort, priority}` or null | yes | Present on `pareto` records |
| `source` | `{store, locator}` | yes | The store file and the pointer into it, so every record links back to its one home |

**D2. The kind enum.** `owner`, `parked`, `pareto`, `route`, `impl`. Outcomes: `parked` is
`open` or `answered`; `pareto` is `filed`, `deferred`, `parked` or `not-worth`; `impl` carries
its sub-kind (`root-cause`, `approach`, `reuse`, `refactor`, `improvement`, `other`), the values
the decision log's Kind column holds today. Mapping from each store:

| Store row | Kind | Outcome |
|---|---|---|
| `owner-decisions.json` row | `owner` | the row's `answer`, else null |
| `pending-decisions.json` row | `parked` | `open` (an answered question is the matching `owner` row with the same `PD-` id) |
| `routing_decisions[]` row | `route` | null; `text` summarises the set flags, `reason` is the router `rationale` |
| `queue.json` `pareto` with priority >= 30 | `pareto` | `filed` |
| ledger finding with `gain`/`effort` and status `deferred` | `pareto` | `deferred` (`refs` carry `deferred_to_issue`) |
| ledger finding with status `not-worth` | `pareto` | `not-worth` |
| `campaign_scope.entries` of kind `parked` or `deferred` | `pareto` (actor `owner`) | `parked` or `deferred` |
| `campaign_scope.entries` of kind `in`, `out`, `blocked-upstream` | `owner` | the scope kind |
| `decision-log.md` Records row | `impl` | the row's Kind |

**D3. Write sites: wrap, never replace.** No new decision store is written. Every record
keeps its one home, the store its writer already owns (ADR-052 § Decision, "each fact has one
home"). The journal is a pure read-time projection of those stores. `owner-decisions.json`
keeps its readable shape because `scripts/lib/concept-approval.ts:29` reads it for the V-AUTO-03
gate. The orchestrator stays the sole writer of every store it writes today. The contract
travels as an optional `decision_record` section of the doc contract each plugin already
ships (`scripts/lib/doc-contract.default.json` in blackhole,
`mercure-plugin/schemas/doc-contract.json` in mercure). The two files are not exchanged yet:
`scripts/lib/doc-contract.ts` looks for mercure's copy at `documentation/schema/doc-contract.json`
under the installed mercure root (`DOC_CONTRACT_RELATIVE_PATH`), not at `schemas/doc-contract.json`,
and mercure's file has other top-level keys than the `lifecycle` and `archive` sections the
loader parses. Slice 1 closes that gap. The section declares `schema_version`, the field table D1, the kind and outcome
enums D2 and the decision-log columns (`PR/Issue | Kind | Touch Paths | Decision | Why`). A
loader that does not know the section drops it (unknown keys are dropped), so either plugin can
ship it first.

**D4. Search and filter.** Filters: `kind`, `issue`, `pr`, `actor`, `repo`, a date range and a
case-insensitive substring of `text` and `reason`. The default view lists newest first and
hides `route` records, which are shown only when `kind=route` is selected. Retention follows each
source's own rotation (decision-log past 500 rows to
`documentation/reference/_archive/decision-log-*.md`, ledger snapshots under
`.blackhole/archive/`). Archived rows are projected only on request (`--include-archives`), never
by default.

**D5. One header convention.** Every ADR either plugin adds from now on uses lifecycle
frontmatter (`type`, `summary`, `status`, `review_trigger`, `created`, `last_updated`,
`related`), as blackhole's ADRs and mercure's newer ADRs (for example mercure's own ADR numbered 140) already do.
Mercure's extra template keys (`number`, `title`, `supersedes`, `scope`, `tracking_initiative`)
stay mercure-only and optional. Older bold-header ADRs are not migrated.

**D6. What mercure provides and what each plugin adds.**

| Concern | Mercure already provides | Mercure adds (slice 3) | Blackhole adds (slices 1 and 2) |
|---|---|---|---|
| Doc lifecycle, ADR shape, indexes | frontmatter schema, ADR template, decisions INDEX, `schemas/doc-contract.json` | the `decision_record` section in `schemas/doc-contract.json` | the same section in `doc-contract.default.json`, parsed by `doc-contract.ts` |
| Implementation decision records | the Hard Choice Decision Record format | persisting each record as one row of `documentation/reference/decision-log.md` (x-fix, x-implement, x-design) | already persisted (ADR-012 E4); projected as `impl` |
| Owner, parked, Pareto, route decisions | none (campaign concepts) | none | projection of the six campaign stores (D2) |
| Search and display | none | none | `scripts/decision-journal.ts` CLI, status page Decisions panel, board-card count |

**D7. Surface.** The Decisions panel replaces the status page's existing "Your decisions"
section (subtract before add, V-PAT-05). The "Decisions waiting for you" list stays where it is,
because it is an action list, not history. The panel sits below the board, as the owner
approved on 2026-12-08. Ruling R-006 orders the page with decisions after scope and config, so
slice 2 amends R-006 with that approval as its source (`documentation/reference/product-principles.md`
§ R-006). The panel keeps R-006's visual rules: pale panels, a small radius, bordered cards,
colour only on status words, and no pills, gradients or emoji. Filters are plain links; no client
framework is added. Each board card shows `N decisions` as a link that opens the panel filtered on
that issue.

### Follow-up slices

**Slice 1: blackhole decision journal data source** (blackhole repo).
Scope: parse the `decision_record` section; add a pure projection module and a search CLI.
Touch paths: `scripts/lib/doc-contract.default.json`, `scripts/lib/doc-contract.ts`,
`scripts/lib/decision-journal.ts` (new), `scripts/decision-journal.ts` (new), their tests.
- [ ] `bun run scripts/decision-journal.ts --json --campaign-dir <fixture>` prints one record per fixture row, with at least one record per kind and per `pareto` outcome, each passing the contract's field check (unit test).
- [ ] A run writes nothing: the fixture campaign dir is byte-identical before and after (test), and `git diff --stat main -- scripts/lib/concept-approval.ts scripts/campaign-record.ts` is empty.
- [ ] `--kind`, `--issue`, `--pr`, `--actor`, `--since`, `--text` each return only matching records; `route` records appear only under `--kind route` (unit tests).
- [ ] Archived decision-log rows appear only with `--include-archives` (unit test).
- [ ] A malformed store row is skipped and counted in a `skipped` field, never thrown (unit test).
- [ ] The loader resolves mercure's contract at the path mercure publishes (`schemas/doc-contract.json` under the installed plugin root), parses the `decision_record` section into the resolved contract, and `hashDocContract` covers it: a fixture whose mercure section differs from the bundled one changes the hash (unit test).
- [ ] A `pareto` record built from a `V-SEC-*` finding carries only the V-code and its issue or PR ref; its summary and reason are omitted from the projection unless `--include-security-text` is passed (unit test).
- [ ] The projection reuses `readDecisions` (`scripts/lib/campaign-status/record.ts:93`) and the pending-decisions helpers instead of re-reading those files (review check, V-INT-02).

**Slice 2: status page Decisions panel and board view** (blackhole repo).
Scope: render the journal on the status page and the board.
Touch paths: `scripts/lib/campaign-status/**`, `templates/status-dashboard/index.html`,
`src/references/status-page.md`, `documentation/reference/product-principles.md` (R-006 amendment).
- [ ] The HTML page shows a Decisions panel below the board, newest first, with kind links (`all`, `owner`, `parked`, `pareto`, `route`, `impl`), an issue filter and a "show more" control; "Your decisions" no longer renders (dashboard test).
- [ ] Route records are absent by default and present when the `route` filter is active (test).
- [ ] Each board card with at least one record shows `N decisions` linking to the panel filtered on that issue (test).
- [ ] Every record field is HTML-escaped before render; a record whose text is `<script>alert(1)</script>` renders as text (test, V-SEC-04).
- [ ] The page never passes `--include-security-text`: a fixture `V-SEC-*` finding's summary and reason are absent from the rendered HTML (test), and `src/references/status-page.md` states that the page's visibility is the publishing platform's, not a repo control.
- [ ] R-006 in `product-principles.md` is amended to the new order with `rulings_revision` incremented by 1, and the PR carries visual evidence (V-VIS-01).

**Slice 3: mercure persists and publishes decision records** (filed on the mercure repo).
Scope: publish the contract section and persist mercure's Decision Records.
Touch paths: `mercure-plugin/schemas/doc-contract.json`, `mercure-plugin/rules/mercure-doc-governance.md`,
`mercure-plugin/skills/x-fix/**`, `mercure-plugin/skills/x-implement/**`, `mercure-plugin/skills/x-design/**`.
- [ ] `schemas/doc-contract.json` carries a `decision_record` section whose keys and enum values equal blackhole's bundled section, and `scripts/doc-contract.test.js` passes.
- [ ] `mercure-doc-governance.md` documents the section in § Machine-Readable Contract.
- [ ] x-fix, x-implement and x-design append each Decision Record as one row of `documentation/reference/decision-log.md` with the contract's columns, creating the file with lifecycle frontmatter when absent.
- [ ] A test or validator check fails when a decision-log row lacks a Kind from the contract's `impl` sub-kinds.

## Options + Trade-off Matrix

Decision type `data-model-change` (`design-rubric.md`): Risk 35, Reversibility 25,
Maintainability 20, Effort 20. Scores are 1 to 5, where 5 is best.

| Option | Risk | Reversibility | Maintainability | Effort | Weighted (primary) |
|---|---|---|---|---|---|
| A: read-time projection over the existing stores, contract in the shared doc contract | 5 | 5 | 3 | 4 | 4.40 |
| B: one append-only JSONL journal that replaces the stores | 1 | 1 | 4 | 1 | 1.60 |
| C: a JSONL journal written alongside the stores (dual write) | 3 | 4 | 2 | 2 | 2.85 |

## Alternatives Considered

**B, one journal that replaces the stores.** The strongest case: one file, one writer API, one
reader. Search becomes a filter over one array instead of a join over seven shapes. Retention
becomes one rotation rule, and the record ids are real, not derived. Mercure could write the
same file. If blackhole were starting fresh, B would win. It loses here because it rewrites five
writers and every reader at once, including the fail-closed V-AUTO-03 gate
(`concept-approval.ts:29`): a migration bug would park every design and brainstorm issue. It also
moves the tracked, reviewable `decision-log.md` into gitignored state, and rollback means a
reverse migration.

**C, a journal written alongside the stores.** The strongest case: reads are as cheap as in B,
history survives source rotation, and no existing reader changes. It loses because it creates a
second copy of every fact with no atomicity between the two writes. A missed or failed append
silently drops a record from the panel, and nothing detects the gap. It touches every writer, as
B does, but removes no store.

**The cost of A, stated plainly.** The projection has to parse seven heterogeneous sources,
including a markdown table. Records with no native id or timestamp (`queue.json` `pareto`,
`campaign_scope` entries) get derived ids and dates, so they are less stable than stored ones.
Every future change to a source shape must update the projection in the same PR. Render time
grows with the ledger, which slice 1 bounds by default filters and archive opt-in. Mercure's
`impl` records stay empty until slice 3 ships.

## Adversarial Evaluation

Two blind critics scored the options without seeing the primary's choice. Both ranked A first
(weighted margins 49.4% and 51.1%, against the primary's 35.2%). Both raised a CRITICAL
discriminating finding against B (the V-AUTO-03 gate fails closed on a botched migration) and
against C (two sources of truth that drift without detection). Neither raised a CRITICAL finding
against A. Their NOTABLE findings on A are taken into the design. Derived ids and ordering must
be deterministic: D1 defines the id rule, and slice 1 tests it. The contract section is inert
until a loader parses it, and mercure's `impl` kind has no source until slice 3: D3 and D6 say
so, and slice 1 parses the section. Both critics cited ADR-052, which has no post-acceptance
amendments.

## Component Decomposition

Responsibilities: the existing stores (unchanged), the contract section (shape and enums), the
projection (pure, read-only), the search CLI, and the status page renderer.

```mermaid
flowchart LR
  subgraph Stores[Existing stores, unchanged writers]
    OD[owner-decisions.json]
    PD[pending-decisions.json]
    LG[findings-ledger.json]
    Q[queue.json pareto]
    SC[config.json campaign_scope]
    DL[decision-log.md]
  end
  DC[doc contract decision_record section] --> PJ
  OD --> PJ[decision-journal.ts projection]
  PD --> PJ
  LG --> PJ
  Q --> PJ
  SC --> PJ
  DL --> PJ
  PJ --> CLI[decision-journal CLI search]
  PJ --> SP[status page Decisions panel and board count]
  MR[mercure decision-log.md rows, slice 3] --> DL
```

## Design Principles Validation

| Axis | Score | Note |
|---|---|---|
| SRP | ✓ | Stores keep writing; the projection only maps; the renderer only renders |
| OCP | ✓ | A new kind is a contract value and one mapping row, with no change to existing writers |
| DRY | ✓ | No fact is copied into a second store; the projection reuses the existing readers |
| KISS | ~ | A seven-source projection is more code than one journal, which is the accepted cost of keeping each fact's one home |
| YAGNI | ✓ | No new state file, no write API, no client framework |
| Pattern | ✓ | A read-side projection over one-home facts, the ADR-052 pattern |

## Refactoring Impact Analysis

| Consumer | Classification | Note |
|---|---|---|
| `scripts/lib/concept-approval.ts:29` | TRANSPARENT | `owner-decisions.json` read shape unchanged |
| `scripts/lib/campaign-status/record.ts:93` | TRANSPARENT | `readDecisions` reused by the projection |
| `scripts/campaign-record.ts:57` | TRANSPARENT | writer unchanged, no second write |
| `scripts/lib/campaign-status/pending-decisions.ts:10` | TRANSPARENT | file and entity key unchanged |
| `scripts/decision-log-append.ts:155` | TRANSPARENT | append protocol and columns unchanged |
| `scripts/lib/record-route.ts` | TRANSPARENT | `routing_decisions` rows are read, not reshaped |
| `scripts/lib/doc-contract.ts:56` | TRANSPARENT | the new optional section is dropped until slice 1 parses it |
| `scripts/lib/campaign-status/dashboard.ts:351` | DEPRECATION | "Your decisions" is replaced by the Decisions panel in slice 2 |

## Assumption Audit

| Assumption | Mark | Note |
|---|---|---|
| Every kind the owner listed has a local source | ✓ | D2 maps each kind to a store read on 2026-12-08 |
| Projecting seven stores at render time is fast enough | ~ | Not measured; slice 1 bounds it by default filters and archive opt-in |
| `doc-contract.ts` drops unknown sections | ✓ | `scripts/lib/doc-contract.ts:12` |
| Mercure will accept the `decision_record` section | ◐ | Filed as slice 3; until then blackhole's bundled copy is the only one |
| Owner free text in records is safe to render | ✗ | Not safe as is; slice 2 escapes every field (V-SEC-04) |
| The board-below placement needs a ruling change | ✓ | R-006 orders decisions last; slice 2 amends it |

## Consequences

Positive: one searchable "why" across owner, parked, Pareto, route and implementation
decisions, with no store migration and no risk to the V-AUTO-03 gate. Mercure gains persistence
for decisions it currently loses, through a contract it already publishes.

Negative: the projection must follow every change to a source shape. Derived ids for
`queue.json` and scope rows are less stable than stored ids. The contract exists in two files
(one per plugin). Until slice 1 lands, nothing detects a drift between them: the loader does not
read mercure's file, and `hashDocContract` hashes only the parsed contract, which drops unknown
sections. After slice 1 a drift surfaces as a doc-contract hash change on the doc-health signal
(`V-DOCHEALTH-03`), not as a blocking check. Records shown on the status page include owner free
text, route rationales and finding reasons. The page's private-by-default publishing is platform
behaviour that nothing in the repo enforces, and the owner can share the link, so slice 2 keeps
security finding text out of the page instead of relying on it.

## Gate

`scripts/design-aggregate.ts` verdict, verbatim:

```json
{
  "status": "ready",
  "winner": "Option A",
  "reasons": [],
  "scorer_results": [
    { "scorer": "primary", "winner": "Option A", "margin": 35.22727272727273 },
    { "scorer": "critic_a", "winner": "Option A", "margin": 49.38271604938272 },
    { "scorer": "critic_b", "winner": "Option A", "margin": 51.086956521739125 }
  ]
}
```

## Post-acceptance amendments

### 2026-12-29 — Plain `#decisions` anchors in static `--html` (#4064)

Following the retirement of hosted `ArtifactData` status-page publication (ADR-052 amendment
2026-12-29, #4048 Q2, #4064), the interactive filter links in D7 (which lived only in the
removed hosted page template) are retired. Static `--html` (`scripts/lib/campaign-status/html.ts`)
renders the Decisions panel below the stage board (first 10 non-route rows, remainder in a native
`<details>`, route records omitted from the default HTML view) and each board card with decision
records carries a plain `#decisions` anchor with the count. Archive-inclusive access to non-route decisions remains available via
`scripts/decision-journal.ts --include-archives`, and route records are included with
`--kind route` (alongside filters `--issue`, `--pr`, `--actor`, `--since`, and `--text`;
`campaign-status.ts --json` is capped at the newest 200 non-route and 100 route rows with
truncated text and offers no filters).
