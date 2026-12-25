---
type: plan
summary: "[Kaizen] Remove dead ADR-047/064 exports (isCampaignAgentType, hasNoAgentType, isCampaignScoped) from campaign-scope.js"
status: archived
outcome: implemented
review_trigger: "on issue-close #3334"
created: 2026-12-25
last_updated: 2026-12-25
issue: "#3334"
track: skip
route: {"task_type":"refactor","plan_mode":"skip","security_review_required":false}
---

# Plan - Issue #3334

## Objective
Issue #3334 needs no implementation plan: its route is `plan_mode: skip` (`task_type: refactor`), and it asks for the dead exports `isCampaignAgentType`, `hasNoAgentType` and `isCampaignScoped` to be removed from `templates/hooks/pretooluse/utils/campaign-scope.js`.

## Touch-Paths
N/A — skip track makes no code changes.

## Why-no-plan
This record was written after the implementation, while the review was in progress; it is not a plan that preceded the code.

- **Implementation**: PR #3338, branch `antigravity/issue-3334`, head `0d364f4fc88f235519c0ee1a23ac570001acd05c`. Another campaign lane wrote the code.
- **What it does**: deletes the three functions with their comments, and trims `module.exports` to `{ CAMPAIGN_AGENT_TYPES, isOrchestratorCaller }`.
- **Source file**: `templates/hooks/pretooluse/utils/campaign-scope.js`.
- **Specs**: the diff adds and changes no spec.
- **Documentation**: the diff changes no documentation page and no generated copy.
- **API surface**: the module no longer exports the three removed functions; the issue states that they have no caller and no test in the repository.

## Rollback
N/A — this record changes no code. The code change is carried by PR #3338.
