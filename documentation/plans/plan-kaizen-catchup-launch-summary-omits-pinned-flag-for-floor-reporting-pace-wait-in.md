---
type: plan
summary: "[Kaizen] Catchup launch summary omits pinned flag for --floor, reporting PACE-WAIT instead of STOP-CAMPAIGN"
status: archived
outcome: implemented
review_trigger: "on issue-close #3814"
created: 2026-12-28
last_updated: 2026-12-28
issue: "#3814"
track: skip
route: {"task_type":"bugfix","plan_mode":"skip","security_review_required":false}
---

# Plan - Issue #3814

## Objective
Issue #3814 needs no implementation plan: its route is `plan_mode: skip` (`task_type: bugfix`). It asks for: [Kaizen] Catchup launch summary omits pinned flag for --floor, reporting PACE-WAIT instead of STOP-CAMPAIGN.

## Touch-Paths
N/A — skip track makes no code changes.

## Why-no-plan
This record was written after the implementation, during the review; it is not a plan that preceded the code.

- **Implementation**: PR #3865, branch `antigravity/issue-3814`, head `29cca7109336ab43b06a8b78f8b61994978311b6`. Another campaign lane wrote the code.
- **What it does**: The pull request passes a pinned-floor flag from the catchup launch summary to the floor gate. When the owner gives `--floor`, the summary's Budget row now reports STOP-CAMPAIGN instead of PACE-WAIT once weekly usage is within one point of that floor, matching the runtime gate. A computed floor behaves as before. The generated plugin copies are updated to match the source.
- **Source files**: `scripts/lib/campaign-status/budget.ts`, `scripts/lib/campaign-status/launch-cli.ts`.
- **Specs**: `scripts/campaign-status.test.ts`, `scripts/lib/campaign-status/launch-budget-rows.test.ts`. The added tests check that a pinned floor gives STOP-CAMPAIGN (in the panel, the launch summary CLI and the usage-budget CLI), while an unpinned or computed floor still gives PACE-WAIT.
- **Documentation**: the diff changes no documentation page. The diff also carries 6 generated plugin copies.

## Rollback
N/A — this record changes no code. The code change is carried by PR #3865.
