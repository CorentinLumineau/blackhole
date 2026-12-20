---
type: plan
summary: "Document the bun PATH prepend of the SessionStart hook in hook-schemas.md and the README"
status: archived
outcome: implemented
review_trigger: "on issue-close #2609"
created: 2026-12-20
last_updated: 2026-12-20
adopted_pr: 2612
---
# Plan - Issue #2609

## Objective
Document the bun PATH prepend that #2607 added to the Claude `SessionStart` hook. Retroactive plan for the already-open PR #2612 (adopted, ADR-084): the diff adds one clause each to `src/references/hook-schemas.md` and `README.md` (Windows note) saying the hook, besides exporting `BLACKHOLE_PLUGIN_ROOT`, prepends `${BUN_INSTALL:-$HOME/.bun}/bin` to PATH via `$CLAUDE_ENV_FILE` when bun is installed there but not on PATH, plus the 11 generated copies of `hook-schemas.md`. Pareto 3 x (11-1) = 30, at the gate.

## Touch-Paths
- `src/references/hook-schemas.md`
- `README.md`
- plus all generated dist trees per `scripts/lib/build/targets.ts` (regenerated copies of `hook-schemas.md`)

## Documentation Impact
This plan is the documentation change itself: the SessionStart hook description in `src/references/hook-schemas.md` (line ~129) and the README Windows note (line ~164). No other companion docs.

## Task Steps
1. **hook-schemas.md clause (already in PR #2612)**: `src/references/hook-schemas.md` states the SessionStart hook also prepends the bun bin dir to PATH. — **AC**: `grep -n "BUN_INSTALL" src/references/hook-schemas.md` matches the SessionStart hook paragraph.
2. **README clause (already in PR #2612)**: the README Windows note mentions the same PATH prepend. — **AC**: `grep -n "BUN_INSTALL" README.md` matches the Windows note.
3. **Generated copies**: all compiled copies of `hook-schemas.md` carry the change. — **AC**: after `bun run build`, `git status` shows no uncommitted generated-tree changes and the PR diff includes the 11 copies.
4. **Verify**: lint only, no tests (docs); push and read CI. — **AC**: CI on the pushed head is green, job names and statuses quoted.
