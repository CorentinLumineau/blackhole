---
type: plan
summary: "[Kaizen] Decompose 411-line e2e scenario runner into sandbox-git and forge-events modules"
status: archived
outcome: implemented
review_trigger: "on issue-close #3366"
created: 2026-12-25
last_updated: 2026-12-25
issue: "#3366"
track: skip
route: {"task_type":"refactor","plan_mode":"skip","security_review_required":false}
---

# Plan - Issue #3366

## Objective
Issue #3366 is recorded on the skip track (`task_type: refactor`), with no implementation plan. It asks for the sandbox git plumbing to be extracted from the 411-line `scripts/lib/e2e/runner.ts` into `sandbox-git.ts`, and for the `runForgeEvent` switch to be replaced with a typed handler map in `forge-events.ts`, keeping `runner.ts` as the thin scenario orchestrator that re-exports the current public symbols.

## Touch-Paths
N/A — skip track makes no code changes.

## Why-no-plan
This record was written after the implementation, during the review; it is not a plan that preceded the code.

- **Implementation**: PR #3376, branch `antigravity/issue-3366`, head `ba3a05cf90024272a45b06c5777cfe8d320e26e7`. Another campaign lane wrote the code (up to `45558a5db`); the reviewing lane then added three commits: stricter specs for both new modules, `sandboxGitEnv(hostEnv)`, and module internals kept private.
- **What it does**: `sandbox-git.ts` takes the sandbox git environment, commit and tree construction, origin setup, the seed commit and the branch preparation for `open-pr`. `forge-events.ts` takes the `ForgeEventStep` type and dispatches its six variants through `FORGE_EVENT_HANDLERS`. `runner.ts` is 243 lines at the head, with `runScenario` split into helpers for the sandbox environment, the shim check, step execution and output collection; it re-exports the moved public symbols. The PR describes no behavioural change.
- **Guard change**: in `scripts/checks/git-network-guard.check.ts`, the no-remote module pattern now names `e2e/sandbox-git` in place of `e2e/runner`.
- **Source files**: `scripts/lib/e2e/runner.ts`, `scripts/lib/e2e/sandbox-git.ts`, `scripts/lib/e2e/forge-events.ts`, `scripts/checks/git-network-guard.check.ts`.
- **Specs**: new `scripts/lib/e2e/sandbox-git.test.ts` and `scripts/lib/e2e/forge-events.test.ts`.
- **Documentation**: the PR also adds `documentation/audits/hunt-best-practices-wave-3-3366.md` and its row in `documentation/INDEX.md`.

## Rollback
N/A — this record changes no code. The code change is carried by PR #3376.
