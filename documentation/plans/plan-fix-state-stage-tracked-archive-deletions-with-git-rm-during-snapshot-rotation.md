---
issue: 2164
type: plan
summary: "Stage git-tracked archive snapshot deletions with git rm and stage the replacement snapshot during rotation in state-write-guard.ts"
status: archived
outcome: implemented
review_trigger: "on issue-close #2164"
created: 2026-12-10
last_updated: 2026-12-10
supersedes_adr: null
related: [documentation/plans/plan-fix-state-stage-tracked-archive-deletions-with-git-rm-during-snapshot-rotation.md]
---

# Plan — Issue #2164

## Objective

Fix `pruneArchiveSnapshots` in `scripts/lib/state-write-guard.ts` so rotating git-tracked archive snapshots removes tracked files via `git rm` (staging the deletion) and stages the replacement snapshot (`git add`), eliminating unstaged deletions (` D`) in consumer checkouts while leaving untracked and non-git archive directories unchanged.

## Touch-Paths

- `scripts/lib/state-write-guard.ts`
- `scripts/lib/state-write-guard.test.ts`

## Steps

1. Add TDD regression tests in `scripts/lib/state-write-guard.test.ts` covering tracked rotation, untracked rotation, mixed tracked+untracked rotation, and inherited `GIT_DIR`/`GIT_WORK_TREE` env sanitization.
2. Update `pruneArchiveSnapshots` in `scripts/lib/state-write-guard.ts` to reuse `GIT_REPO_ENV_VARS` from `./git-env-guard.ts`, detect tracked rotated files via `git -C <archiveDir> ls-files -z`, delete tracked files with `git -C <archiveDir> rm -f -q`, stage the newly created replacement snapshot with `git -C <archiveDir> add -- <newest>`, and keep `fs.rmSync` for untracked/non-git files (with safe fallback on git failure).
3. Rebuild distribution mirrors (`bun run build`), regenerate `documentation/INDEX.md`, and verify `bun run verify` and targeted tests.
