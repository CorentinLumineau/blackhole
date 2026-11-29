---
issue: 1507
plan_base_commit: 9ddde441daacb5ad01a0c65adc3cafa8a97e1f86
track: quick
task_type: refactor
recommended_disposition: close
---

# Issue 1507: moot, already delivered by ADR-065 (#1647)

## Objective
No work. Issue #1507 is follow-up B of ADR-061: re-audit `git-main-clone-guard.js` and `bash-patterns.json`, and drop the removal shapes from `findRemovalInvocations`. All three targets are gone on origin/main.

## Evidence
- ADR-065 (accepted 2026-11-26, supersedes ADR-061) deletes every blocking PreToolUse guard; commit 3c6dad82 "remove every blocking PreToolUse guard from every harness build (ADR-065) (#1647)".
- `templates/hooks/pretooluse/` now holds only `patterns/file-patterns.json` (sensitiveFiles data for the staging gate and V-SEC-11).
- `git grep -ln "git-main-clone-guard\|bash-patterns\|shell-invocation-scan\|findRemovalInvocations\|worktree-removal-guard" -- src scripts templates` returns nothing at 9ddde441.
- Remaining mentions are only in `documentation/` (ADRs, plans, reviews), which are historical records.

## Touch-Paths
None.

## Task Steps
1. Close #1507 as completed by #1647 / ADR-065 (no code change).

## Codebase Conventions
Not applicable (no change).

## Quality Gate Results
touch_paths_declared PASS (none); schema_baseline PASS (n/a). No staging written: nothing to stage for a close disposition.
