---
type: plan
summary: "[Kaizen] findBareJsonParseBypasses splits by line before matching, missing multi-line JSON.parse(fs.readFileSync(...)) calls"
status: archived
outcome: implemented
review_trigger: "on issue-close #3853"
created: 2026-12-28
last_updated: 2026-12-28
issue: "#3853"
track: skip
route: {"task_type":"bugfix","plan_mode":"skip","security_review_required":true}
---

# Plan - Issue #3853

## Objective
Issue #3853 needs no implementation plan: its route is `plan_mode: skip` (`task_type: bugfix`). It asks for: [Kaizen] findBareJsonParseBypasses splits by line before matching, missing multi-line JSON.parse(fs.readFileSync(...)) calls.

## Touch-Paths
N/A — skip track makes no code changes.

## Why-no-plan
This record was written after the implementation, during the review; it is not a plan that preceded the code.

- **Implementation**: PR #3862, branch `antigravity/issue-3853`, head `04e8f45fec4bb3099df7459832ae230e841db48c`. Another campaign lane wrote the code.
- **What it does**: findBareJsonParseBypasses (check V-JSONREAD-01) now matches the bare-parse pattern against the whole comment- and string-stripped file instead of one line at a time, so a JSON.parse(readFileSync(...)) call split over several lines is reported. Each match is reported at the line of its JSON.parse(, taken from the match offset, with at most one report per line. The pattern, the exempt file, the .test.ts exclusion and the function signature are unchanged.
- **Source files**: `scripts/checks/read-json-file.check.ts`.
- **Specs**: `scripts/verify.read-json-file.test.ts`. Three new tests for multi-line calls (fs. prefix, no prefix, intervening comment) expect hits that origin/main code does not produce, and a fourth, which also passes on main, pins the one-report-per-line rule that the new Set now enforces.
- **Documentation**: the diff changes no documentation page.

## Rollback
N/A — this record changes no code. The code change is carried by PR #3862.
