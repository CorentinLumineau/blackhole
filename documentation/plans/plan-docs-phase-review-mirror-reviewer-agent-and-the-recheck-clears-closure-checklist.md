---
type: plan
summary: "Mirror --reviewer-agent and the recheck-clears-closure checklist item into phase-review and three aggregate-invocation docs"
status: archived
outcome: implemented
review_trigger: "on issue-close #2125"
created: 2026-12-10
last_updated: 2026-12-10
---


# Plan - Issue #2125

## Objective

Mirror the required `review-aggregate.ts --reviewer-agent` flag (added by #2127, merged) into the four docs that still show the old aggregate invocation, so an orchestrator following them does not fail closed. `phase-review.md` also gains the checklist item that a later independent `recheck[]` entry clears an author-closed finding. `review-core.md` § Aggregate invocation stays the single owner of the rule; the edits cite it and never restate it (V-DRY-01).

Scope was widened by the owner's comment (F-00951, V-SCOPE-03 WARN): `worker-schemas.md`, `orchestrator.md` and `orchestrator-handoff.md` join `phase-review.md`.

Pareto: Gain 3, Effort 1, Priority 3 x (11 - 1) = 30 (>= 30).

## Touch-Paths

- `src/references/phase-review.md` (checklist line 17 gains `--reviewer-agent <spawned agent type>`; new `recheck[]`-clears-closure checklist item citing `review-core.md` § Aggregate invocation and `merge-gate.md` § Review independence)
- `src/references/worker-schemas.md` (CLI synopsis, line 489: add `--reviewer-agent <agent type spawned>`)
- `src/agents/orchestrator.md` (line 71: add `--reviewer-agent`)
- `src/references/orchestrator-handoff.md` (line 83: add `--reviewer-agent`)
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact

None — the Touch-Paths are the playbook documentation itself; no companion or consumer doc (`ARCHITECTURE.md`, `DESIGN.md`, ADR index) changes.

## Task Steps

1. `phase-review.md:17`: in the aggregate-invocation checklist item, add `--reviewer-agent <agent type spawned>` (the type the orchestrator spawned, never one the reviewer self-reported) before `--base-ref`, and cite `review-core.md` § Aggregate invocation.
2. `phase-review.md`: add one checklist item after it: an author-closed finding (`wrong`, `intentional`, `not-worth`) is cleared only by a later independent `recheck[]` entry; cite `review-core.md` § Aggregate invocation and `merge-gate.md` § Review independence; no restated rule text.
3. `worker-schemas.md:489`, `orchestrator.md:71`, `orchestrator-handoff.md:83`: add `--reviewer-agent` to each invocation, in the position `review-core.md:324` uses.
4. Run `bun run build`, then `bun run verify`.

## Task Breakdown

| # | Task | AC (machine-verifiable) |
|---|------|-------------------------|
| 1 | phase-review.md aggregate line and new recheck item | `grep -n "reviewer-agent" src/references/phase-review.md` returns at least 2 lines (flag and recheck item); `grep -n "recheck" src/references/phase-review.md` shows the new item citing `review-core.md` |
| 2 | Three mirrored invocations | `grep -c "reviewer-agent" src/references/worker-schemas.md src/agents/orchestrator.md src/references/orchestrator-handoff.md` is at least 1 for each file |
| 3 | All four files covered | `grep -ln reviewer-agent src/references/phase-review.md src/references/worker-schemas.md src/agents/orchestrator.md src/references/orchestrator-handoff.md` lists all four |
| 4 | Build and verify green | `bun run build` and `bun run verify` exit 0 |
| 5 | No rule restatement | The new `phase-review.md` item has no "never a type the reviewer reported about itself" prose (it is cited only); `bun run verify` content-gate checks stay green (V-CONTENTGATE-01) |

## Sprint Contract

Docs-only (no scripts or code change), so no TDD red step applies. Each AC above is a grep or exit-code check.
