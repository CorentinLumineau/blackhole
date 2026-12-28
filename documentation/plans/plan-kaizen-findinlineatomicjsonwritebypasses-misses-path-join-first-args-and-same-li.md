---
type: plan
summary: "[Kaizen] findInlineAtomicJsonWriteBypasses misses path.join(...) first args and same-line writeFileSync/renameSync pairs"
status: archived
outcome: implemented
review_trigger: "on issue-close #3850"
created: 2026-12-28
last_updated: 2026-12-28
issue: "#3850"
track: skip
route: {"task_type":"bugfix","plan_mode":"skip","security_review_required":true}
---

# Plan - Issue #3850

## Objective
Issue #3850 needs no implementation plan: its route is `plan_mode: skip` (`task_type: bugfix`). It asks for: [Kaizen] findInlineAtomicJsonWriteBypasses misses path.join(...) first args and same-line writeFileSync/renameSync pairs.

## Touch-Paths
N/A — skip track makes no code changes.

## Why-no-plan
This record was written after the implementation, during the review; it is not a plan that preceded the code.

- **Implementation**: PR #3860, branch `antigravity/issue-3850`, head `ec43ebe55a888a52562d25a1be04da1238098434`. Another campaign lane wrote the code.
- **What it does**: The pull request changes the V-JSONWRITE-01 check, which finds inline writeFileSync plus renameSync pairs that serialize JSON outside writeJsonAtomic. The payload argument is now read with the shared TypeScript token scan, so a comma nested in the first argument or a call split over lines no longer hides it. Every writeFileSync on a line is paired with the first renameSync after it, on the same line or one of the next eight, and only a JSON.stringify before that rename, or an earlier assignment to the payload variable, counts.
- **Source files**: `scripts/checks/write-json-atomic.check.ts`.
- **Specs**: `scripts/verify.write-json-atomic.test.ts`. The added tests cover a nested first argument, same-line pairs, text payloads and a JSON.stringify after the rename that must not be reported, several writes on one line, and a writeFileSync call split over lines.
- **Documentation**: the diff changes no documentation page.

## Rollback
N/A — this record changes no code. The code change is carried by PR #3860.
