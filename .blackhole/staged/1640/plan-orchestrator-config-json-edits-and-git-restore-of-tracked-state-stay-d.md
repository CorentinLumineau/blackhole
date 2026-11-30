---
type: plan
summary: "Close #1640 as moot: ADR-065 removed the guards, so no narrower orchestrator grant for config.json or tracked-state restore is needed"
status: current
review_trigger: "on issue-close #1640"
created: 2026-11-29
last_updated: 2026-11-29
---
# Plan: no narrower orchestrator grant; #1640 is moot

## Objective
Close #1640: the PreToolUse guards it asks to narrow were removed by ADR-065.

## Touch-Paths
N/A. No code change.

## Why-no-plan
ADR-064 and ADR-043 are both superseded by ADR-065, which deletes every blocking PreToolUse guard. `isOrchestratorCaller`, `git-main-clone-guard` and the `bash-outside-assigned-worktree` deny are absent from `src/`, `scripts/` and `hooks/` on origin/main. Nothing remains to grant.

## Rollback
N/A.
