---
type: plan
summary: "Plan to withhold security-sensitive text on the status page's pending-decisions, owner/blocked-note and open-findings panels"
status: archived
outcome: implemented
review_trigger: "on issue-close #2132"
created: 2026-12-09
last_updated: 2026-12-11
related: [documentation/decisions/ADR-083-shared-decision-record-contract.md]
---

# Plan - Issue #2132

## Objective

Withhold security-sensitive free text on the three status-page panels PR #2131 (issue #2083) left
open: `pending_decisions` (parked `question`), owner and blocked-board `notes`, and `ledger_open`
(`V-SEC-*` finding `summary`). One predicate decides sensitivity: `isSecuritySensitive(issue?, route?)`
from `scripts/lib/decision-journal.ts`. Pareto per the issue: gain 6, effort 5, priority 36, above
the filing gate of 30.

**Prerequisite met (refreshed at `d0568c391`).** #2131 merged (d06b0081b); `isSecuritySensitive` is
exported at `scripts/lib/decision-journal.ts:60` and consumed by the journal (lines 162, 204, 246) and
`scripts/lib/roadmap/render.ts:60,84`. This plan **imports** it and never redefines it (`V-INT-02`).
`--include-security-text` already exists on the journal and roadmap CLIs; it does not yet exist on
`scripts/campaign-status.ts`.

Possible-duplicate scan: none (`documentation/` has no plan for this issue).

## Touch-Paths

- `scripts/lib/campaign-status/security-text.ts` (new: withheld-text helpers, one place)
- `scripts/lib/campaign-status/security-text.test.ts` (new)
- `scripts/lib/campaign-status/report.ts` (`buildStatusReport` input, `toItem` notes, `ledger_open`, `pending_decisions`)
- `scripts/lib/campaign-status/run-state.ts` (`pendingRows`)
- `scripts/lib/campaign-status/board.ts` (blocked and owner card `status`)
- `scripts/lib/campaign-status/dashboard.ts` (text dashboard notes lines, `Ledger open`, `renderRunSection`)
- `scripts/lib/campaign-status/html.ts` (only if a renderer reads raw `issue.notes`, `classLi` line 227)
- `scripts/campaign-status.ts` (`--include-security-text` flag, pass-through)
- `scripts/lib/campaign-status/report.test.ts`, `run-state.test.ts`, `board.test.ts`, `dashboard.test.ts`, `html.test.ts`, `data.test.ts` (tests per panel)
- `scripts/lib/campaign-status/data-fixture.ts` (fixture rows: one security-sensitive and one clean item per panel)
- `src/references/status-page.md`
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact

`src/references/status-page.md` (Decisions panel paragraph already lists three withheld kinds; add the
three panels here and the flag's scope). No new `documentation/` file beyond the staged plan body
(search-before-write: no existing doc covers this concern). `ARCHITECTURE.md` and `DESIGN.md`:
none, no new subsystem and no token change.

## Critical Files

- `scripts/lib/decision-journal.ts` (read-only here: source of `isSecuritySensitive`)
- `scripts/lib/campaign-status/report.ts`
- `scripts/campaign-status.ts`

## Codebase Conventions

- Predicate reuse, never reimplement: `import { isSecuritySensitive } from '../decision-journal.ts'`
  (`V-INT-02`). Routes resolve the same way the journal does: newest `routing_decisions[]` entry per
  `issue_ref` in `findings-ledger.json`, else `issue.route` on the queue entry. Do not duplicate the
  journal's closure logic: if the journal does not export a reusable lookup, add one small exported
  `buildSecurityLookup(queue, ledger)` to `security-text.ts` that returns `(issueNumber) => boolean`
  built on `isSecuritySensitive`, and keep it the only consumer-side lookup (`V-DRY-01`).
- Redaction text is one constant, `SECURITY_WITHHELD = 'details withheld (security-sensitive)'`,
  mirroring the journal's `Security-sensitive decision (details withheld)` wording
  (`scripts/lib/decision-journal.ts`, `projectParked`).
- Gate tokens survive redaction: an owner note's leading `awaiting-*` / `blocked-escalated` token and
  the `delivered-at-LGTM` / `held_for` prefixes drive classification (`report.ts:80-93,163-179`,
  `blocked-classes.ts:15-20`, `owner-gate.ts:141-145`). Classification keeps reading the **raw**
  queue `issue.notes`; only the text emitted to a surface is redacted.
- A finding redacts when `vcode` starts `V-SEC-` (as `decision-journal.ts:202` does) **or** its
  `issue_ref` issue is security-sensitive; keep `id`, `vcode`, `severity`, `issue_ref`, drop `summary`.
- Tests: `bun:test`, colocated `*.test.ts`, fixtures through `data-fixture.ts`; CLI flags via
  `parseFlags` in `scripts/lib/argv-flags.ts` (`V-ARGV-01`). Run through `with-test-lock`.
- Output-boundary rule: the page, `--data` and `--db-batch` datasets are published surfaces
  (`status-page.md`: page visibility is the platform's, not a repo control).

## Database/API Schema Changes

No persisted-state change. Output contract, additive and shape-preserving:
`StatusReport.pending_decisions[].question`, `StatusItem.notes` (owner/blocked items),
`StatusReport.ledger_open[].summary` keep their types (`string` / `string | null` / `string`); only
the value is `SECURITY_WITHHELD` for a sensitive row. `buildStatusReport` input gains optional
`includeSecurityText?: boolean` (default `false`). CLI gains `--include-security-text` (boolean).
`DATASET_META` descriptions and `STATUS_DATASET_IDS` unchanged, so the template version is not bumped.

## Threat Model

Trigger: `route.security_review_required: true`. Asset: free text describing an unfixed
vulnerability, on a page that may be published to a third-party artifact host.

| STRIDE | Threat | Severity | Mitigation | Status |
|---|---|---|---|---|
| Spoofing | Not applicable: no identity or auth surface changes. A caller cannot claim sensitivity, the predicate reads queue/ledger the orchestrator alone writes. | Low | Single-writer invariant (`blackhole-state.md`); no new input path | Mitigated |
| Tampering | A crafted issue title/label lacking `V-SEC-<n>` and a route flag avoids the predicate | Medium | Predicate also reads the ledger route (`security_review_required`) and the open-finding `vcode`; `ledger_open` keys off the finding's own `V-SEC-` code, not only its issue | Mitigated |
| Repudiation | Redaction hides what the owner needs to act on | Low | Gate token and `id`/`issue`/`vcode`/`severity` stay visible; full text via `--include-security-text` on local outputs | Mitigated |
| Information Disclosure | Parked `question`, owner/blocked `notes`, finding `summary` of a sensitive issue render on the published page, `--data`/`--db-batch` datasets or text dashboard | High | Redact once at report-build and in the text dashboard; tests assert the string is absent from `--json`, `renderStatusHtml`, every `buildStatusData` dataset and `formatDashboard` output for the sensitive fixture, and present for the clean fixture | Mitigated |
| Information Disclosure | `--include-security-text` re-exposes text on a published surface | High | Flag is honored for `--json` and the text dashboard only; `--html`, `--data`, `--db-batch` ignore it (decision below); test passes the flag with `--html` and asserts the text is still absent | Mitigated |
| Denial of Service | Per-item predicate lookup is O(items x ledger) | Low | Build the lookup once per report (a `Map`), not per row; no network or file read added | Mitigated |
| Elevation of Privilege | Redaction breaks owner-gate or blocked classification and a gate is mis-routed | Medium | Classification reads raw `issue.notes`; test asserts `waiting_on_owner`, `blocked_classes` and board `stage` are identical with and without a sensitive note | Mitigated |

Residual (Accepted Risk, Low): a sensitive fact embedded in a **title** stays visible; titles are
the public forge issue title (same stance as the journal).

## UI Interpretation Gate

The UI here is the status page (`--html`) and the Data dashboard. Mockup of a sensitive owner item
and a sensitive open finding after the change:

```
Waiting on you (1)
  #201 <public title>                      awaiting-plan-approval
        details withheld (security-sensitive)

Decisions waiting for you (1)
  details withheld (security-sensitive) — recommended: A · holds 1 item

Open findings (2)
  BLOCK V-SEC-03  details withheld (security-sensitive)  #201
  WARN  V-DRY-02  duplicated table-row split              #202
```

### Owner said

> "PR #2131 (#2083) unified `isSecuritySensitive(issue?, route?)` across the status-page Decisions panel (`scripts/lib/decision-journal.ts`) and the roadmap (`scripts/lib/roadmap/render.ts`). However, several sibling status-page panels still emit unredacted text for security-sensitive issues (`V-SEC-<n>` in title/labels or `security_review_required: true`) without consulting `isSecuritySensitive` or `--include-security-text`"

> "Apply `isSecuritySensitive` (shared from `scripts/lib/decision-journal.ts`, plus `V-SEC-` open-finding redaction) across `pending_decisions`, `ownerDetail` / blocked board card notes, and `ledger_open` on the status page (`--json`, `--html`, `--data` / `--db-batch`, and text dashboard) unless `--include-security-text` is passed."

### I interpreted

- A sensitive row keeps its place, id, severity, vcode and gate token and shows one fixed
  placeholder in place of the free text, same as the Decisions panel. No panel is hidden.
- "unless `--include-security-text` is passed" is read as a flag on the `campaign-status.ts` CLI.
- Redaction applies at report-build time so every output (`--json`, `--html`, `--data`,
  `--db-batch`, text) inherits it from one place.

### Open ambiguities

- Does `--include-security-text` unlock the **published** outputs (`--html`, `--data`,
  `--db-batch`)? `status-page.md` and ADR-083 say the page never passes it, and the issue text
  lists those outputs as covered "unless the flag is passed". Default taken here: the flag unlocks
  `--json` and the text dashboard only; the three published outputs always redact. If you want the
  flag honored everywhere, say so and Task 6 drops one condition.

## Execution Strategy & Stop Conditions

- If `git grep -n "export const isSecuritySensitive" scripts/lib/decision-journal.ts` finds nothing at implement start, then stop and return blocked; do not define a local predicate.
- If a redaction test shows `waiting_on_owner`, `blocked_classes` or a board `stage` changing for a sensitive note, then revert that change and re-apply redaction at the output site only.
- If `grep -rn "includeSecurityText" scripts/lib/campaign-status` shows the option reaching `html.ts`, `data.ts` or a `--db-batch` path, then abort and remove it.
- If any edit modifies `scripts/lib/decision-journal.ts`, then revert it: the predicate is imported read-only.
- If the full suite shows a changed `data.test.ts` dataset key set or `DATASET_META` entry, then revert; this is a value-only change.

## Dependency Blast-Radius

Interface changed: `buildStatusReport` input (+`includeSecurityText`), values of `pending_decisions[].question`, `StatusItem.notes`, `ledger_open[].summary`, `pendingRows(pending, ...)` signature (+lookup).

| Consumer | Classification | Note | verification |
|---|---|---|---|
| `scripts/lib/campaign-status/html.ts:212,227,272,300` | TRANSPARENT | renders report values verbatim; `classLi` line 227 reads raw `i.notes` of a `StatusItem`, redacted upstream by `toItem` | reasoned: items come only from `toItem`, whose `notes` becomes the redacted value |
| `scripts/lib/campaign-status/data.ts:102` | TRANSPARENT | `pending` dataset spreads `pending_decisions` | reasoned: value-only change, keys unchanged |
| `scripts/lib/campaign-status/dashboard.ts:46,59,167,365` | BREAKING | text dashboard reads raw queue/ledger, not the report; needs its own redaction call | executed: `with-test-lock bun test scripts/lib/campaign-status/dashboard.test.ts` on plan base before editing, pass counts recorded by implementer |
| `scripts/lib/campaign-status/board.ts:129,142` | BREAKING | reads raw `issue.notes`/owner detail into card `status` | executed: `with-test-lock bun test scripts/lib/campaign-status/board.test.ts` on plan base before editing |
| `scripts/lib/campaign-status/owner-gate.ts:141-145`, `blocked-classes.ts` | TRANSPARENT | classification stays on raw notes, untouched | reasoned: files not edited |
| `scripts/lib/campaign-status/report.ts:364,270` (`ownerItems`, headline) | DEPRECATION | `ownerDetail(item)` feeds the headline; reads redacted `item.notes` after change | reasoned: redacted note falls to its gate token, then `next_step` |

## Task Breakdown

- [ ] **1. TDD Baseline**: run `with-test-lock bun test scripts/lib/campaign-status scripts/campaign-status.test.ts` on `main` (contains #2131) and quote pass/fail counts. — **AC**: counts quoted in the completion evidence; `export const isSecuritySensitive` present in `scripts/lib/decision-journal.ts`.
- [ ] **2. Redaction helpers (test first)**: add `security-text.ts` with `SECURITY_WITHHELD`, `buildSecurityLookup(queue, ledger)`, `redactNote(note)` (keeps a leading `awaiting-*`/`blocked-escalated` token, replaces the rest) and `redactFindingSummary(finding, lookup)`; write `security-text.test.ts` first. — **AC**: tests fail before the module exists, pass after; they cover title `V-SEC-<n>`, label `V-SEC-<n>`, `security_review_required: true` with no `V-SEC` in title or labels (via ledger route and via `issue.route`), and a clean issue returning the input unchanged.
- [ ] **3. pending_decisions**: `pendingRows` takes the lookup and replaces `question` with `SECURITY_WITHHELD` when any issue in `d.blocks` is sensitive; `buildStatusReport` passes it. — **AC**: new `run-state.test.ts` cases pass: sensitive parked question absent from `JSON.stringify(report.pending_decisions)`, `recommended`/`waiting_items`/`gate` unchanged; clean question preserved.
- [ ] **4. Owner and blocked notes**: redact in `toItem` (`report.ts:133`) and in `board.ts` card `status` (owner detail line 130, blocked `firstClause(issue.notes)` line 142); classification keeps raw notes. — **AC**: `report.test.ts` and `board.test.ts` cases pass: a sensitive `awaiting-plan-approval: <secret text>` note renders `awaiting-plan-approval` plus the placeholder, `<secret text>` absent from `renderStatusHtml`, `buildStatusData` and `--json`; `waiting_on_owner`, `blocked_classes` and card `stage` equal the unredacted-run values; clean note preserved.
- [ ] **5. ledger_open and text dashboard**: redact `summary` in `report.ts:464` and in `dashboard.ts` `renderLedgerOpenSection`, notes lines 46/59 and `renderRunSection`. — **AC**: `dashboard.test.ts` and `html.test.ts` cases pass: a `V-SEC-03` open finding and an open finding on a `security_review_required: true` issue show `id`, `vcode`, `severity`, `issue_ref` and no `summary` text in `formatDashboard`, `renderStatusHtml`, `buildStatusData` and `--json`; a non-security finding keeps its summary.
- [ ] **6. CLI flag**: add `--include-security-text` to `campaign-status.ts` via `parseFlags`; set `includeSecurityText` for `--json` and text only; `--html`, `--data`, `--db-batch` never pass it. — **AC**: `bun run scripts/campaign-status.ts --json --include-security-text` on the fixture campaign contains the sensitive strings, the same flag with `--html` does not (CLI test); `grep -rn "includeSecurityText" scripts/lib/campaign-status/html.ts scripts/lib/campaign-status/data.ts` returns nothing.
- [ ] **7. Docs**: update `src/references/status-page.md` (panels covered, flag scope, published outputs always redact, `V-SEC-` finding summary withheld); regenerate dist trees with `bun run build`. — **AC**: `grep -n "pending\|Open findings\|include-security-text" src/references/status-page.md` shows the new sentences; `bun run build` leaves no uncommitted drift beyond the generated trees; V-DOCSYNC-01 satisfied in the same PR.
- [ ] **8. Verify Integrity**: run the full affected suite, `bun run verify`, lint. — **AC**: green, counts quoted; `git diff --name-only` shows only Touch-Paths files and generated trees.

## Sprint Contract

Done when: the three panels withhold sensitive text by default on every output; the flag unlocks
`--json` and text only; classification is unchanged; each panel has a withheld-and-preserved test
pair including the `security_review_required: true`-without-`V-SEC` case; `status-page.md` matches.

## Quality Gate Results

| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | PASS |
| `ac_mapping` | PASS |
| `critical_files_exist` | PASS |
| `mitigation_concrete` | PASS |
| `plan_over_budget` | ADVISORY: plan exceeds max_files (18), max_domains (8); the listed test files are colocated with their modules and the dist trees are generated, so the real edit set is smaller |
| `ac_sweep_conflict` / `ac_sweep_scope` / `touch_paths_ssot_gap` | PASS |
