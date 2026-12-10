---
type: plan
summary: "Plan for issue 1680: the pending_count drawing prints an explicit zero state (0 decisions waiting) so the Data page check passes; template version 10 to 11"
status: archived
outcome: implemented
review_trigger: "on issue-close #1680"
created: 2026-11-29
last_updated: 2026-11-29
---
# Plan: pending_count drawing renders an explicit zero state

## Objective
With the `pending` dataset `[]` (no parked owner decision, the normal state) the `pending_count` drawing in `templates/status-dashboard/index.html` shows "0 decisions waiting" and the Data type page check no longer reports `not_empty` on `pending_count`. A test covers the empty case, and `bh-template-version` goes 10 to 11 so published dashboards pick it up on their next refresh (status-page.md § Refresh procedure step 4).

## Touch-Paths
- `templates/status-dashboard/index.html` (version meta line 2, the `<h2>`/`<b data-draw="pending_count">` at lines 102, the `pending_count` drawing at lines 401-404)
- `scripts/lib/campaign-status/dashboard-template.test.ts` (version pin at line 27, new empty-pending test)
- Generated from the template by `bun run build`, plus all generated dist trees per `scripts/lib/build/targets.ts` (`plugins/*/templates/status-dashboard/index.html`, `.agents/build/templates/status-dashboard/index.html`): never hand-edited.
- Not touched: `src/references/status-page.md` (the refresh procedure already keys on the version), `scripts/campaign-status.ts` (reads the version by regex), `contributor-contract.json` (absent in this repo; no owner-gated path is touched).

## Documentation Impact
None — the refresh procedure and the version rule are already documented; the fix is a template text change plus a version bump, and no reference doc names the count's wording.

## Codebase Conventions
- Template writes values with `textContent` only (test "writes values with textContent only"); keep it so.
- A drawing shows a dash `—` when its dataset status is not `ok`; the explicit zero applies only to `ok` with zero rows. Keep that split.
- The empty line for the `pending` list stays as is (`data-empty="pending"`); do not add a second empty mechanism for the count.
- Template version bumps by one per template change (history: 7 to 8 in issue #1306).
- Tests for drawings extract the drawing's own text from the template (`script.slice(script.indexOf("dash.draw('<name>', ("))`) and run it, rather than copying logic; follow the `bhFilter` test at dashboard-template.test.ts:303-316.
- Datasets are fed by `buildStatusData` / `fixtureReport` (`scripts/lib/campaign-status/data*.ts`); `pending` is empty in the fixture when no decision is parked.

## UI Interpretation Gate

### Owner said
"With `pending` = `[]` the `pending_count` drawing renders an explicit zero state ("0 decisions waiting") instead of nothing, and the page check passes." (issue #1680 acceptance, no comments)

### I interpreted
Mockup of the "Decisions" panel header, before and after:

```
before (pending = []):  Decisions waiting for you  0        <- page check: pending_count not_empty fails
after  (pending = []):  Your decisions  0 decisions waiting
after  (1 row):         Your decisions  1 decision waiting
after  (status not ok): Your decisions  —
```
The count's text carries the unit ("N decision(s) waiting", singular at 1), so the heading no longer repeats "waiting"; the heading becomes "Your decisions". The list below keeps "No decision is waiting for you." for the empty list.

### Open ambiguities
[NEEDS CLARIFICATION: the issue does not say what makes the host's `not_empty` check treat the bare "0" as empty (the static `0` is already in the markup). Proposed technical choice: assume the check reads the drawn text of `pending_count` and fails on a bare numeric zero or on the bound-but-empty `pending` source; the fix writes a non-numeric explicit sentence. Confirm on the first refreshed dashboard that the page check passes; if it still fails, add a `data-empty="pending_count"` companion line like the other drawings.]

## Task Steps
1. Write the failing test, then change the template.
2. Template: `<meta name="bh-template-version" content="11">`; heading text "Your decisions"; the static fallback inside `<b data-draw="pending_count">` becomes `0 decisions waiting`; the `pending_count` drawing sets `el.textContent = st === 'ok' ? n + (n === 1 ? ' decision waiting' : ' decisions waiting') : '—'` where `n = rowsOf('pending').length`.
3. Update the version pin at dashboard-template.test.ts:27 to `"11"`.
4. `bun run build`, run it a second time (second run leaves no diff), then `bun run verify`.

## Task Breakdown
- [ ] **Write Failing Test**: in `scripts/lib/campaign-status/dashboard-template.test.ts` add a test that extracts the `pending_count` drawing chunk and runs it with stubs for `dash.data` and `rowsOf`: `pending` `ok` with 0 rows gives "0 decisions waiting", 1 row gives "1 decision waiting", 3 rows gives "3 decisions waiting", status `loading` gives "—". Also assert the markup holds no bare `>0</b>` for `data-draw="pending_count"`. — **AC**: `bun test scripts/lib/campaign-status/dashboard-template.test.ts` fails on the new test before the template change, for the expected reason (text is "0").
- [ ] **Implement Minimal Logic**: template edits of Step 2 only. — **AC**: the new test passes; `grep -c 'content="11"' templates/status-dashboard/index.html` is 1 and `content="10"` is 0; the version pin test passes at 11.
- [ ] **Regenerate dist trees**: `bun run build` twice. — **AC**: the second run leaves `git status --short` unchanged versus the first; the copies under `plugins/` and `.agents/build/` equal `templates/status-dashboard/index.html` byte for byte (`diff` exits 0).
- [ ] **Verify Integrity**: `bun test scripts/lib/campaign-status/dashboard-template.test.ts` and `bun run verify` (never the full suite). — **AC**: both exit 0, output quoted in the completion evidence; no file outside Touch-Paths and the generated trees modified.

## Execution Strategy & Stop Conditions
- If the two `bun run build` runs differ, stop and report; do not hand-edit generated trees.
- If any other test pins the old heading or the bare `0` text, update it in the same change only when it sits in dashboard-template.test.ts; if it sits elsewhere, stop and amend Touch-Paths.

## Sprint Contract
One template text change, one version bump, one test. No new dependency, no abstraction.

## Scope Amendments
- `src/references/coordinator-dashboard.md` (line 138, the `pending_decisions` row) joins the Touch-Paths: it names the Data dashboard template panel, which this change leaves reading "Your decisions" with a "N decisions waiting" count, so the prose must match the template. `src/references/decision-parking.md` and `src/references/status-page.md` were edited in an earlier round and are reverted: they describe the text dashboard and `--html` panels, which still print "Decisions waiting for you".
