---
type: plan
summary: "Status page header shows state changed N min ago and page refreshed M min ago, computed in the reader's browser (slice B of #1681)"
status: archived
outcome: implemented
review_trigger: "on issue-close #1928"
created: 2026-12-04
last_updated: 2026-12-04
related: [.blackhole/plans/issue-1681.md]
---


# Plan - Issue #1928: state age and refresh age on the status page (slice B of #1681)

## Objective
The status page header (`.cd-meta`) reads `<campaign> · <state> · state changed N min ago · page refreshed M min ago`, both ages computed in the reader's browser from `overview.last_activity_at` and `overview.generated_at`. Replaces today's `updated <age>`. Pareto: Gain 4, Effort 2, Priority 4 x 9 = 36 (>= 30, proceed). Blocked-by #1927 (PR #1930) has merged.

## UI Interpretation Gate
`ui_gate: approved`, reused from the gate the owner released on parent issue #1681 (`.blackhole/plans/issue-1681.md` § UI Interpretation Gate). This slice only changes wording inside the existing header line; no new layout. Ruling R-006: plain muted text in the existing `.cd-meta` line, no pills, uppercase labels, borders or emoji. The STALE banner (`.cd-stale`, `bhState`) is untouched.

## Touch-Paths
- `templates/status-dashboard/index.html`
- `scripts/lib/campaign-status/dashboard-template.test.ts`
- `src/references/status-page.md`
plus all generated dist trees per `scripts/lib/build/targets.ts` (only if `bun run build` regenerates a copy of these sources).

## Documentation Impact
`src/references/status-page.md` § Header line: one line saying the header shows `state changed <age> · page refreshed <age>`. No other doc.

## Codebase Conventions
- Template logic that the test runs lives between `/* bh-stale:start */` and `/* bh-stale:end */` (`index.html` ~line 177-192); the test extracts it with `loadStalenessFns` (`dashboard-template.test.ts:14-21`). Reuse `bhAgo` for the `N min ago` text (V-INT-02); do not write a second formatter.
- Cells are `data-draw` spans filled by `dash.draw(...)`; the 60 s `tick` (index.html ~286) redraws `state` and `activity`. Values via `textContent` only.
- `firstOf('overview')` returns null when the overview dataset is not `ok`; that already yields `—` for the activity cell, and the refresh cell follows the same path.

## Task Steps
1. **Test first** (`dashboard-template.test.ts`): extend `loadStalenessFns` to also return `bhFreshness`; add a `describe` that, with a fixed `now`, asserts the exact output for two overviews that differ only in `last_activity_at` (4 min then 30 min before `now`) with `generated_at` 1 min before `now`: `{ changed: '4 min ago', refreshed: '1 min ago' }` then `{ changed: '30 min ago', refreshed: '1 min ago' }`; a `null` overview gives `—` for both; an unparseable `generated_at` gives `—` for refreshed only. Add a template-text assertion that `.cd-meta` contains `state changed` and `page refreshed`, and no longer contains `updated <span`. Bump `TEMPLATE_VERSION` to the `origin/main` marker value plus 1 (12 on this base, so 13; re-read at implement time).
2. **Template** (`index.html`): inside the bh-stale block add pure `bhFreshness(overview, nowMs)` returning `{ changed, refreshed }` strings: `changed` from `bhState(overview, nowMs).ageMs` (via `bhAgo`, else `—`), `refreshed` from `Date.parse(overview.generated_at)` clamped at 0 (via `bhAgo`, else `—`). In the header replace `updated <span data-draw="activity" ...>` with `state changed <span data-draw="activity" ...>` followed by ` · page refreshed <span data-draw="refreshed" data-source="overview" data-field="generated_at" data-row="0">—</span>`, keeping the `forge` span after it. Draw `activity` from `bhFreshness(...).changed` and add a `refreshed` draw (same `tick` object) from `.refreshed`; add `dash.draw('refreshed')` to the 60 s tick. No new dataset, column or id. Bump `bh-template-version` to `origin/main` value plus 1 (`content="13"`).
3. **Doc** (`status-page.md`): update the header line at ~197 to `<campaign> · <state> · state changed <age> · page refreshed <age>`; the "migrates on next refresh" note (~154) stays as is.
4. **Verify (CI, not local)**: push; read the `dashboard-template` and `verify` jobs on the PR head. Locally, at most one focused `bun test scripts/lib/campaign-status/dashboard-template.test.ts` through `with-test-lock`.

## Acceptance Criteria
- **AC1**: `bhFreshness` evaluated from the template's marker block with fixed `now` returns `changed: '4 min ago'` / `refreshed: '1 min ago'`, then `changed: '30 min ago'` / `refreshed: '1 min ago'` for inputs differing only in `last_activity_at`; a swapped or dropped field fails the exact-text asserts (`dashboard-template.test.ts`).
- **AC2**: `.cd-meta` markup carries `state changed` and `page refreshed`, each in its own `data-draw` span; values are written with `textContent` only (existing no-`innerHTML` test stays green) and show `—` for a null overview (test).
- **AC3**: `STATUS_DATASET_IDS`, the `overview` row shape and `DATASET_META` are unchanged (existing "reads every dataset the plugin writes and no other" and loader tests stay green; `git diff` touches no file under `scripts/lib/campaign-status/` other than the test).
- **AC4**: `bh-template-version` equals the `origin/main` value plus 1, read at implement time, and the test's `TEMPLATE_VERSION` equals it (existing marker test).
- **AC5 (live render)**: on a real Data page the header shows both ages and every store-kind dataset loads with status `ok`; record whether Sources reads `datasets/<id>.updated` (carried over from #1927 / PR #1930). Proof records this as `unavailable: no real Data page reachable from the implement worktree (needs a published Claude Data artifact)`.

## Proof
Commands run and CI job results on the pushed head, plus `unavailable: no real Data page reachable from the implement worktree (needs a published Claude Data artifact)` for AC5.

## Out of Scope
Threshold tinting of the refresh age (R-006), a heartbeat or polling dataset (#1732 hook, gate is slice C), store-source refresh (#1927, merged), the STALE banner.

## Touch-Paths Completeness Advisory
None: no row-add or new-check-module language; the single marker-block edit and its test and doc are all listed.
