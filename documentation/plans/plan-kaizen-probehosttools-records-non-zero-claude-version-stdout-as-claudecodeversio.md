---
type: plan
summary: "[Kaizen] probeHostTools records non-zero claude --version stdout as claudeCodeVersion instead of \"unknown\""
status: archived
outcome: implemented
review_trigger: "on issue-close #3817"
created: 2026-12-28
last_updated: 2026-12-28
issue: "#3817"
track: skip
route: {"task_type":"bugfix","plan_mode":"skip","security_review_required":false}
---

# Plan - Issue #3817

## Objective
Issue #3817 needs no implementation plan: its route is `plan_mode: skip` (`task_type: bugfix`). It asks for: [Kaizen] probeHostTools records non-zero claude --version stdout as claudeCodeVersion instead of "unknown".

## Touch-Paths
N/A — skip track makes no code changes.

## Why-no-plan
This record was written after the implementation, during the review; it is not a plan that preceded the code.

- **Implementation**: PR #3864, branch `antigravity/issue-3817`, head `bead84a25b871407e5118b085254c69aefccbcef`. Another campaign lane wrote the code.
- **What it does**: The pull request changes probeHostTools so that claudeCodeVersion takes the stdout of `claude --version` only when the command exits with status 0. A non-zero or missing exit status now records 'unknown' in the live attestation instead of the command's output. The 'claude-unavailable' fail reason is unchanged, and one regression test is added.
- **Source files**: `scripts/lib/e2e/live/commands.ts`.
- **Specs**: `scripts/lib/e2e/live/commands.test.ts`. The added test checks that a `claude --version` probe exiting 1 with error text on stdout yields claudeCodeVersion 'unknown' and the reason 'claude-unavailable', with the jq and plugin versions unaffected.
- **Documentation**: the diff changes no documentation page.

## Rollback
N/A — this record changes no code. The code change is carried by PR #3864.
