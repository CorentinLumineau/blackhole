---
type: plan
summary: "Make implementers rebuild and commit generated mirrors before push, and plans declare generated trees (issue #2054)"
status: archived
outcome: implemented
review_trigger: "on issue-close #2054"
created: 2026-12-08
last_updated: 2026-12-08
---

# Plan - Issue #2054

## Objective
Stop implementer PRs opening with stale generated mirrors (`V-BUILD-01`), and stop plans omitting the generated trees from Touch-Paths (`V-SCOPE-02`). Prose-only fix in two agent prompts; `scripts/pr-gate.ts` named in the queue does not exist and is not needed (the AC allows the implementer pre-push step alone).

## Touch-Paths
- `src/agents/implementer.md`
- `src/agents/planner.md`
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
None — agent prompt wording only; `src/references/phase-implement.md` § Quality gate (pre-PR) already states the ordering and stays the SSOT.

## Task Steps
1. `src/agents/implementer.md` (the `V-BUILD-01` bullet near line 109): add a pre-push refusal — immediately before `git push`, run `bun run build` then `git status --porcelain`; any output means commit source plus regenerated output, and the implementer does not push or open the PR until the porcelain is empty. Applies to every edit under `src/**` and `scripts/**` (e.g. `scripts/lib/*.ts` mirrors under `plugins/*/scripts/lib/`). Cite `phase-implement.md` § Quality gate rather than restating the ordering.
2. `src/agents/planner.md` Quick Track Touch-Paths bullet: widen the trigger from "build source under `src/**`" to any Touch-Path that a build target mirrors (`src/**` and `scripts/**` such as `scripts/lib/*.ts`), so the "plus all generated dist trees per `scripts/lib/build/targets.ts`" phrase is declared at plan time. Standard Track already cites this bullet by reference; no change to `planner-tracks/02-standard-track.md`.
3. Run `bun run build` and commit the regenerated trees in the same commit.

## Task Breakdown
- [ ] **TDD Baseline**: run `bun run scripts/checks/agents.check.ts` (or the focused agents check) before edits. — **AC**: pass quoted.
- [ ] **Implementer pre-push refusal** (step 1). — **AC**: `grep -c "git status --porcelain" src/agents/implementer.md` increased by one and the bullet names "do not push" while porcelain is non-empty; scope path `src/agents/implementer.md`, no exemptions.
- [ ] **Planner mirrored-source Touch-Paths** (step 2). — **AC**: `grep -n "scripts/lib" src/agents/planner.md` shows the widened trigger inside the Quick Track Touch-Paths bullet.
- [ ] **Verify**: `bun run build` leaves `git status --porcelain` empty after commit; focused agents/content-gate check green (`V-CONTENTGATE-01` budgets for `implementer.md` and `planner.md` not exceeded). — **AC**: both quoted.

