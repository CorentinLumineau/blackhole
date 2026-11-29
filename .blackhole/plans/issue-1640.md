---
issue: 1640
track: skip
plan_base_commit: 9ddde441daacb5ad01a0c65adc3cafa8a97e1f86
recommended_disposition: close
---
# Plan: no narrower orchestrator grant is needed; the guards #1640 targets no longer exist

## Objective
Close #1640 as moot: the denial it asks to narrow was removed by ADR-065, so there is nothing to grant.

## Touch-Paths
N/A. No code change.

## Why-no-plan
- #1640 asks whether `isOrchestratorCaller` should get a narrower grant for `.blackhole/config.json` edits and `git restore -- .blackhole/<tracked file>` (denied by `git-main-clone-guard.js`, ADR-043).
- ADR-064 (the caller predicate and its allow-list) is `status: superseded`, `superseded_by: ADR-065`. ADR-043 is also `superseded_by: ADR-065`.
- ADR-065 (accepted 2026-11-26, issue #1644, PR #1647) removes every blocking PreToolUse guard from every harness build; Claude Code auto mode is the gate.
- On origin/main (9ddde441): no `isOrchestratorCaller`, `git-main-clone-guard` or `bash-outside-assigned-worktree` in `src/`, `scripts/` or `hooks/`; both names appear only in historical ADRs and plans under `documentation/`.
- The issue has no comments, so no later owner ruling overrides this.
- Decision on the question asked: no narrower grant, because no denial exists to narrow. Config and tracked-state safety now rests on the non-hook gates ADR-065 lists (state-write-guard.ts, worktree-per-worker with reviewer V-SCOPE-02, CI verify).

## Rollback
N/A. No changes were made.

## Owner-gated paths
None touched (no contributor-contract.json in this repo).
