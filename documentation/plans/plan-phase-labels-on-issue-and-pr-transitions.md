---
type: plan
summary: "Plan: set and swap mutually exclusive phase:* labels on issue and PR transitions across ForgeAdapter backends (#1778)"
status: archived
outcome: implemented
review_trigger: "on issue-close #1778"
created: 2026-12-02
last_updated: 2026-12-02
---

# Plan - Issue #1778

## Objective
Implement mutually exclusive `phase:*` lifecycle labels (`phase:handle`, `phase:plan`, `phase:implement`, `phase:review`, `phase:loop`) with the purple colour ramp (`E4D9FC` -> `5A2DB8`) across `ForgeAdapter` (`github`, `gitea`, `gitlab`), a non-fatal transition CLI (`scripts/phase-label.ts`) with in-place wave status comment marker (`<!-- blackhole:state ... -->`), backlog-hygiene sweep of stray `phase:*` labels, verification that `claim.ts`/`lane.ts`/`classifyBlocked` ignore `phase:*`, and concise doc/ADR updates.

## Touch-Paths
- `scripts/lib/forge-adapter/phase.ts`
- `scripts/lib/forge-adapter/phase.test.ts`
- `scripts/lib/forge-adapter/types.ts`
- `scripts/lib/forge-adapter/github.ts`
- `scripts/lib/forge-adapter/github.test.ts`
- `scripts/lib/forge-adapter/gitea.ts`
- `scripts/lib/forge-adapter/gitea.test.ts`
- `scripts/lib/forge-adapter/gitlab.ts`
- `scripts/lib/forge-adapter/gitlab.test.ts`
- `scripts/phase-label.ts`
- `scripts/phase-label.test.ts`
- `scripts/lib/backlog-hygiene.ts`
- `scripts/backlog-hygiene.ts`
- `scripts/backlog-hygiene.test.ts`
- `scripts/lib/forge-adapter/claim.test.ts`
- `scripts/lib/lane.test.ts`
- `scripts/lib/campaign-status/blocked-classes.test.ts`
- `src/references/forge-sync.md`
- `src/references/phase-handle.md`
- `src/references/phase-plan.md`
- `src/references/phase-implement.md`
- `src/references/phase-review.md`
- `src/references/phase-loop.md`
- `src/references/coordinator-dashboard.md`
- `documentation/decisions/ADR-054-catchup-mode-quota-pacing.md`
- `documentation/plans/plan-phase-labels-on-issue-and-pr-transitions.md`
- `documentation/INDEX.md`

## Task Breakdown
- [ ] **TDD Baseline Verification**: Run existing forge-adapter, lane, blocked-classes, and backlog-hygiene tests. — **AC**: Baseline tests pass before edits.
- [ ] **Write Failing Tests**: Author tests for `phase.ts`, `phase-label.ts`, GitHub/Gitea/GitLab backends, `backlog-hygiene` stray sweep, and `phase:*` non-interference. — **AC**: New tests fail before implementation.
- [ ] **Implement Phase Labels & Adapter Support**: Implement `phase.ts`, extend `ForgeAdapter`, implement `phase-label.ts`, and add stray `phase:*` sweep in `backlog-hygiene`. — **AC**: All unit, adapter, CLI, and hygiene tests pass.
- [ ] **Docs, Build & Full Verification**: Update phase playbooks, `forge-sync.md`, `coordinator-dashboard.md`, and `ADR-054`, carry plan doc, run `bun run build`, `bun test`, and `bun run verify`. — **AC**: `bun run build`, full `bun test`, and `bun run verify` (`112/112`) pass.
