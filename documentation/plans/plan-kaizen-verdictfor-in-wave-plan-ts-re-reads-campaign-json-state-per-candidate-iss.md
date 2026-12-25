---
type: plan
summary: "[Kaizen] verdictFor in wave-plan.ts re-reads campaign JSON state per candidate issue"
status: archived
outcome: implemented
review_trigger: "on issue-close #3261"
created: 2026-12-25
last_updated: 2026-12-25
issue: "#3261"
track: skip
route: {"task_type":"chore","plan_mode":"skip","security_review_required":false}
---

# Plan - Issue #3261

## Objective
Issue #3261 needs no implementation plan: its route is `plan_mode: skip` (`task_type: chore`), and it asks for the campaign-wide JSON files to be read once per `wave-plan` run instead of once per candidate issue.

## Touch-Paths
N/A — skip track makes no code changes.

## Why-no-plan
This record was written after the implementation because the skip-track step was missed; it is not a plan that preceded the code.

- **Implementation**: PR #3285, branch `claude/issue-3261`, head `45c6c12cd3fba6f77c46f39d10c34265bd2a9eeb`. It was reviewed before this record was written.
- **What it does**: `scripts/wave-plan.ts` uses one dispatch evaluator per campaign dir, so config-derived values, `findings-ledger.json`, `queue.json` and `owner-decisions.json` are read once per run instead of once per candidate. Per-issue files are still read for every verdict.
- **Source files**: `scripts/wave-plan.ts`, `scripts/lib/route-artifacts.ts`, `scripts/lib/concept-approval.ts`, `scripts/lib/plan-base.ts`.
- **Specs**: `scripts/lib/route-artifacts.test.ts`, `scripts/wave-plan.test.ts`.
- **Generated copies**: under `.cursor/` and `plugins/`.
- **API surface**: internal modules only. Two new exports (`campaignDispatchEvaluator`, `conceptApprovalsIn`) and one optional option (`targetBranch`) on `checkCampaignPlanBase`. No existing signature breaks; no schema or config key changes.

## Rollback
N/A — this record changes no code. The code change is carried by PR #3285.
