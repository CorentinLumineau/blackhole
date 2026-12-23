---
type: plan
summary: "feat(metrics): report issues closed per merged pull request, by day and over 7 days"
status: archived
outcome: implemented
review_trigger: "on issue-close #2916"
created: 2026-12-23
last_updated: 2026-12-23
issue: "#2916"
track: quick
supersedes_adr: null
---

# Plan - Issue #2916

## Objective
Show how many issues a merged pull request closes, by day and over the last 7 days, for each repository, so that grouping can be judged.

## Touch-Paths
- `scripts/issues-per-pr.ts`
- `scripts/issues-per-pr.test.ts`
- `scripts/lib/campaign-status/issues-per-pr.ts`
- `scripts/lib/campaign-status/issues-per-pr.test.ts`
- `scripts/lib/campaign-status/forge.ts`
- `scripts/lib/campaign-status/forge.test.ts`
- `scripts/lib/campaign-status/report.ts`
- `scripts/lib/campaign-status/types.ts`
- `scripts/lib/campaign-status/dashboard.ts`
- `scripts/lib/campaign-status/html.ts`
- `scripts/lib/campaign-status/html.test.ts`
- `scripts/campaign-status.ts`
- `scripts/campaign-status.test.ts`
- `src/references/coordinator-dashboard.md`

## Documentation Impact
`src/references/coordinator-dashboard.md`: the new report field and where the page shows it.

## Critical Files
- `scripts/lib/campaign-status/forge.ts`

## Codebase Conventions
- The merged pull requests are read once for a status run (`fetchMergedPrs`), and closing keywords by `closedIssues`.
- A value that was not read is said to be not read. It is never 0.

## Database/API Schema Changes
`campaign-status --json` gains the field `issues_per_pr`. `fetchMergedPrs` returns the list with the point it was cut at.

## Execution Strategy & Stop Conditions
- If the page needs a second forge read for this, stop: the merged list is already there.

## Issue acceptance criteria and checks
| # | criterion | check |
|---|---|---|
| 1 | The script prints the counts by day and the 7-day ratio for each repository | `issues-per-pr.test.ts`; a run on this repository equals the count made by hand |
| 2 | The ratio and the target are on the status page, "not read" when the read failed or was cut short | `campaign-status.test.ts`, `html.test.ts`, the cut listing in both ratio tests |
| 3 | Closing keywords are read with `closedIssues` | `fetchMergedPrs` keeps using it; `forge.test.ts` |

## Task Breakdown
- [ ] **Count**: the pure function and its table. — **AC**: row 1 holds.
- [ ] **Page**: the text dashboard and the HTML page show the line. — **AC**: rows 2 and 3 hold.

## Sprint Contract
Done means the acceptance criteria of the two tasks above.

## Scope Amendments

- 2026-12-23 — widen — `scripts/lib/e2e/coverage.ts` — a new script needs a tier route, and this one reads the clock, so it has no golden.
- 2026-12-23 — widen — `scripts/lib/e2e/coverage.test.ts` — it pins the set of tier routes.
- 2026-12-23 — widen — `scripts/lib/campaign-status/data.ts`, `scripts/lib/campaign-status/data.test.ts`, `src/references/status-page.md` — the published page is drawn from its datasets, so the line needs a row there.
- 2026-12-23 — widen — `scripts/lib/campaign-status/budget.test.ts` — it lists every row of the budget dataset.
