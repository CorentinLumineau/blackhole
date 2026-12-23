---
type: plan
summary: "feat(status): show the median CI wait of merged pull requests"
status: archived
outcome: implemented
review_trigger: "on issue-close #2854"
created: 2026-12-23
last_updated: 2026-12-23
issue: "#2854"
track: quick
supersedes_adr: null
---

# Plan - Issue #2854

## Objective
The campaign status report shows the median CI wait of the pull requests merged in the last 7 days, in `--json` and in the text dashboard.

## Base
It builds on the first slice of #2831 (`summarizeAgentWait` and `readAgentWait`), which is not merged yet. Start after it merges.

## Design decisions
1. **Report field**: `agent_wait`, either null or `{median_ms, pull_requests, without_reading}` as `summarizeAgentWait` returns it at the report's generation time. Null means there is no record file, or it cannot be read.
2. **The report stays pure**: `buildStatusReport` receives the readings; `scripts/campaign-status.ts` reads the file and turns a read error into null. A broken cache never breaks the report.
3. **Dashboard row**, always printed with a report:
   - no record file: `CI wait (7 days): no reading`
   - a record, no pull request in the window: `CI wait (7 days): no reading (no merged pull request)`
   - pull requests, none with a number: `CI wait (7 days): no reading; 3 merged pull requests without one`
   - otherwise: `CI wait (7 days): median 14 min over 6 merged pull requests; 2 without a reading`
4. **Duration**: whole minutes, seconds under one minute. A measured 0 prints `0 s`; a null median never prints a number.
5. **The status page does not change.** The issue asks for `--json` and the text dashboard only, so no before and after screenshots are needed.

## Touch-Paths
- `scripts/lib/campaign-status/types.ts`
- `scripts/lib/campaign-status/report.ts`
- `scripts/lib/campaign-status/report.test.ts`
- `scripts/lib/campaign-status/dashboard.ts`
- `scripts/lib/campaign-status/dashboard.test.ts`
- `scripts/campaign-status.ts`
- `scripts/campaign-status.test.ts`
- `src/references/coordinator-dashboard.md`

Plus all generated dist trees per `scripts/lib/build/targets.ts`.

Not touched: the status page template and its data rows.

## Documentation Impact
One row in the field table of `coordinator-dashboard.md`: the three numbers, the 7-day window, when the field is null, and that a pull request not read yet is in neither count.

## Issue acceptance criteria, red tests and mutations
| # | criterion | red test | mutation that must turn it red |
|---|---|---|---|
| 1 | Median, count and count without a reading, in `--json` and the text dashboard | `report.test.ts`: readings with a group pull request, a null and one older than 7 days give the three numbers; `dashboard.test.ts`: the row prints them | pass the summary a time other than the report's `generated_at` |
| 2 | No record file says no reading, never 0 | `campaign-status.test.ts`: no file and a broken file give `agent_wait: null` and the `no reading` row; `dashboard.test.ts`: only null waits print no number | print a null median as 0 |
| 3 | The dashboard reference describes the row | `dashboard.test.ts`: the field table of `coordinator-dashboard.md` has an `agent_wait` row | delete the row |

## Task Breakdown
- [ ] **Failing tests**: the three rows. — **AC**: each fails for the missing behavior.
- [ ] **Field**: the type, the builder input and the safe read. — **AC**: row 1's report test and row 2's command test pass.
- [ ] **Row and reference**: the dashboard line, the field table, then the build. — **AC**: all three rows pass and `bun run verify` passes.
- [ ] **Mutations**: apply each once and revert. — **AC**: each fails its named test.

## Execution Strategy & Stop Conditions
- If the first slice of #2831 is not on the target branch, or its two functions changed shape, stop and report.
- If the typecheck or a test shows another place that must list every report field, stop and report it when it would pass 12 files.
- If a test shows the status page data changes, halt: the page must stay as it is.
