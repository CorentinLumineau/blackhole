---
type: plan
summary: "[Kaizen] V-TOOLS-01 fails open for any agent file missing from AGENT_TOOL_POLICY_DENY_MATRIX"
status: archived
outcome: implemented
review_trigger: "on issue-close #3873"
created: 2026-12-28
last_updated: 2026-12-28
issue: "#3873"
track: skip
route: {"task_type":"bugfix","plan_mode":"skip","security_review_required":true}
---

# Plan - Issue #3873

## Objective
Issue #3873 needs no implementation plan: its route is `plan_mode: skip` (`task_type: bugfix`). It asks for: [Kaizen] V-TOOLS-01 fails open for any agent file missing from AGENT_TOOL_POLICY_DENY_MATRIX.

## Touch-Paths
N/A — skip track makes no code changes.

## Why-no-plan
This record was written after the implementation, during the review; it is not a plan that preceded the code.

- **Implementation**: PR #3884, branch `antigravity/issue-3873`, head `64aba58b6171c6d0cad18b57ba53b17563551a7b`. Another campaign lane wrote the code.
- **What it does**: The V-TOOLS-01 check now reports an agent file that has no row in AGENT_TOOL_POLICY_DENY_MATRIX, where it previously passed it. The expected argument of validateAgentToolPolicyFrontmatter also accepts undefined, and checkAgentToolPolicy is now exported with an optional agents directory that defaults to src/agents. The tools allowlist guard is collapsed to one line with the same behaviour.
- **Source files**: `scripts/checks/agents.check.ts`.
- **Specs**: `scripts/verify.agents.test.ts`. Two new tests in scripts/verify.agents.test.ts cover the missing-row error, once on the validator and once through checkAgentToolPolicy on a temporary directory holding an unlisted agent file.
- **Documentation**: the diff changes no documentation page.

## Rollback
N/A — this record changes no code. The code change is carried by PR #3884.
