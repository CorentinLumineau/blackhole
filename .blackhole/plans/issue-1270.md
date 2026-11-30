---
issue: 1270
track: quick
task_type: bugfix
plan_base_commit: a98beb4b186e30c5ec58455d625fade0d8293a4a
threat_screen_passed: null
ui_gate: approved
approved_by: orchestrator (autonomy full)
created: 2026-11-18
---

# Plan: issue 1270 — status dashboard Completed, Issues filed, Scope

## Objective
The default text dashboard (`campaign-status.ts`, `formatDashboard`) stops dumping every done entry, lists filed issues newest first with a cap, and prints its `### Scope` from the same source as `--summary`. One PR, `Closes #1270`. Pareto: Gain 6, Effort 2, Priority 6 x 9 = 54 (>= 30). Depends on #1278 (renderer baseline). The `doc_carry` status line (#1297) is out of scope.

## Touch-Paths
- `scripts/lib/campaign-status/dashboard.ts` (`renderCompletedSection`, `renderFiledSection`, `renderViewSection`, `formatDashboard` wiring)
- `scripts/lib/campaign-status/dashboard.test.ts`, `scripts/campaign-status.test.ts`, `scripts/lib/campaign-status/campaign-dashboard.test.ts` (tests, red first)
- `src/references/coordinator-dashboard.md` (the two lines that describe Scope and Issues filed)
- plus all generated dist trees per `scripts/lib/build/targets.ts`
- Not touched: `html.ts`, `dashboard-template*`, `report.ts` (JSON report shape), `queue.ts` `discoveryFilings` (sort in the renderer so `campaign-status.ts` consumers keep their order).

## Documentation Impact
`src/references/coordinator-dashboard.md` line on Scope ("Scope not recorded" when none) and the Issues filed line change; `src/references/status-page.md` describes the HTML page, which keeps "Scope not recorded", so it is unchanged. No ADR, no README change.

## UI Interpretation Gate
Approved by the orchestrator under autonomy `full` (`config.json`). `route.ui` is true, size `s`.

### Owner said
- "`### Completed (queue)` prints all 583 done entries on one line, about 15 KB, which buries the dashboard"
- "`### Issues filed (deferred discoveries)` lists entries from the very first turns (#1118–#1144) rather than recent ones"
- "`### Scope` says `Scope not recorded`, while `--summary` on the same state says `all open issues`"
- "Completed shows the last N (for example 10) with a count. Issues filed shows the newest first, capped. Scope reads the same source as `--summary`."

### I interpreted
Textual mockup of the text dashboard after the change (583 done, 40 filings, no recorded scope entries, no scope filter):

```
**Scope:** all open issues · **Turn:** 12 · **Queue refreshed:** 2026-11-18T16:00:00Z
...
### Scope
all open issues

### Completed (queue)
#1301 → PR #1305 · #1299 → PR #1302 · #1298 → PR #1300 · ... (10 entries, highest issue number first)
- …and 573 more

### Issues filed (deferred discoveries)
- **#1311** — <summary> (`V-DOC-05`)
... (10 entries, highest issue number first)
- …and 30 more
```

- N = 10, the existing `SECTION_CAP` and `capOverflowLine` idiom (`dashboard.ts`), so the "count" is the "…and K more" line; the `**Queue:** … 583 done` header line already carries the total. Headings stay byte-identical (tests assert them).
- "Newest" = highest issue number: the queue and the ledger carry no completion timestamp, and forge issue numbers only grow.
- `### Scope`: when no scope entries are recorded, print the scope label from the same formatter the header line and `--summary` use (`formatScopeLabel`), instead of "Scope not recorded". When entries are recorded, they print as today, with no label line added.

### Open ambiguities
- The `--html` page and `--data` Scope panel keep "Scope not recorded"; fixing them touches the template contract (`dashboard-template.test.ts`). Left as a follow-up unless the owner wants it in this PR.
- Duplicate filings of one issue (two ledger rows deferred to the same issue) are not deduplicated; not requested.

## Task Breakdown
- [ ] **TDD Baseline**: run the touched suites first: `scripts/lib/campaign-status/dashboard.test.ts`, `scripts/campaign-status.test.ts`, `campaign-dashboard.test.ts`. — **AC**: pass counts quoted in the completion evidence.
- [ ] **Failing tests**: (a) 25 done entries render exactly 10 ids, in descending order, plus `- …and 15 more`; 10 or fewer done entries print no overflow line. (b) 15 deferred filings in ascending order render the 10 highest, descending, plus `- …and 5 more`. (c) with `scope_record.recorded === false` the `### Scope` body equals `formatScopeLabel(scope)` and never contains "Scope not recorded"; with recorded entries the body is unchanged. — **AC**: each test fails before the change for the stated reason (red-before-green).
- [ ] **Implement**: cap and sort in `renderCompletedSection`/`renderFiledSection` using `SECTION_CAP`/`capOverflowLine`; thread `scopeLabel` into `renderViewSection`. — **AC**: the tests above pass; `bun run scripts/campaign-status.ts --json` output is byte-identical to before on the same state (report shape untouched).
- [ ] **Docs**: update the two `coordinator-dashboard.md` lines. — **AC**: `git grep -n 'Scope not recorded' -- src/references/coordinator-dashboard.md` returns nothing; `status-page.md` unchanged.
- [ ] **Verify**: lint/typecheck of the touched files and the focused specs; CI runs the full suites. — **AC**: focused specs green, CI head green quoted.
- [ ] **Scout**: one improvement within the diff boundary (e.g. note the third copy of the "all open issues" label in `overview.ts` `scopeFilter` as a follow-up, not fixed here). — **AC**: Improvement Record present.

## Sprint Contract
Per-task ACs above; done = focused specs green, CI green on the pushed head, no file outside Touch-Paths.
