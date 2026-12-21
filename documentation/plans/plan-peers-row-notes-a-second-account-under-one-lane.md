---
type: plan
summary: "Peers row notes a second account reading usage under one lane (display only, issue #2665)"
status: archived
outcome: implemented
review_trigger: "on issue-close #2665"
created: 2026-12-21
last_updated: 2026-12-21
---
# Plan - Issue #2665: the Peers row notes a second account under one lane (display only)

## Objective
When the `usage-history.jsonl` readings observed within the 40-minute peer lease show more than one weekly `resets_at` that has not expired yet, and no lane is set (`catchup.lane` or the invocation's `--lane`), the launch-summary Peers row adds a note: more than one account read usage for this campaign under one lane, so set `catchup.lane` per account. The note is display only: the detect verdict, the row's options and unattended start are unchanged. Part of #2663. Pareto: gain=4 effort=2 priority=36.

## Touch-Paths
- `scripts/lib/usage-history.ts` (new pure `liveAccountWindows`)
- `scripts/lib/usage-history.test.ts` (its tests)
- `scripts/lib/campaign-status/launch-summary.ts` (`LaunchSummaryInput.accountWindows`, Peers row note)
- `scripts/lib/campaign-status/launch-summary.test.ts` (row tests)
- `scripts/campaign-status.ts` (reads the history and passes the count)
- `src/references/launch-gate.md` (Peers row text)
- Build copies of the changed shipped scripts and docs (`bun run build`)
- `documentation/plans/plan-peers-row-notes-a-second-account-under-one-lane.md` (this plan, carried) and `documentation/INDEX.md`

## Scope Amendments

- 2026-12-21 — widen — `scripts/lib/usage-budget.ts` — export `SAME_WINDOW_SECONDS` so `liveAccountWindows` reuses the `weeklyPace` window tolerance instead of a copy
- 2026-12-21 — widen — `scripts/campaign-status.test.ts` — CLI wiring test: the note at `--now`, gone past the lease

## Documentation Impact
`src/references/launch-gate.md` § summary table, Peers row: one clause naming the second-account note and that it never changes the verdict.

## Task Steps
1. Test first (red): `liveAccountWindows(readings, now, leaseSeconds)` returns the distinct unexpired `resets_at` of readings observed within the lease: one account → 1 window; two unexpired → 2; an expired reading and one older than the lease are ignored.
2. Test first (red): the Peers row value carries the note when `accountWindows >= 2` and no lane is set; no note with one window or with a lane set; options, `adjustable` and consequence unchanged.
3. Implement both, wire `campaign-status.ts` (`readUsageHistory` on `<campaignDir>/usage-history.jsonl`, lease `PEER_LEASE_MINUTES`), update `launch-gate.md`, run `bun run build`.

## Acceptance Criteria (machine-verifiable)
- **AC1**: `bun test scripts/lib/usage-history.test.ts scripts/lib/campaign-status/launch-summary.test.ts` passes, including the new cases (red before step 3).
- **AC2**: the new row tests assert the Peers row options and consequence are identical with and without the note.

## Quality Gate Results (Quick)
- touch_paths_declared: PASS
- schema_baseline: PASS (no state or config schema change; one optional summary input)
