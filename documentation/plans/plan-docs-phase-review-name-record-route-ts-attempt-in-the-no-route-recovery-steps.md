---
type: plan
summary: "Plan to name record-route.ts attempt before the router spawn in phase-review's no-route recovery steps"
status: archived
outcome: implemented
review_trigger: "on issue-close #2630"
created: 2026-12-20
last_updated: 2026-12-20
issue: 2630
---

# Plan - Issue #2630



## Objective

Name `record-route.ts attempt` before the router spawn in `src/references/phase-review.md` § Own-lane PR with no recorded route, so an orchestrator following the recovery procedure increments `router_attempts` and the `ROUTER_ATTEMPT_LIMIT` park (added by #2629) can fire. The mechanism is documented in the `route` row of `src/references/queue-dag.md`; the new step references it by name and does not restate it (V-DRY-01).

## Touch-Paths

- `src/references/phase-review.md` (§ Own-lane PR with no recorded route, steps 1-2)
- plus all generated dist trees per `scripts/lib/build/targets.ts`

`fixtures/evals/fixtures.lock.json` is not a touch-path: `grep -c phase-review fixtures/evals/fixtures.lock.json` returns 0.

## Documentation Impact

None — the edited file is the documentation; `queue-dag.md` already documents the command and stays unchanged.

## Task Steps

1. In the numbered recovery list, insert a step before the router spawn: run `bun run scripts/record-route.ts attempt --campaign-dir <abs .blackhole> --issue <N>`; the counter, the `ROUTER_ATTEMPT_LIMIT` park and its clearing on record are in `queue-dag.md` § `route` row (cite by name, no restatement). Renumber the following steps; keep step 2's `record-route.ts` (record) distinct from `attempt`.
2. `bun run build` to regenerate dist trees.

## Acceptance Criteria

- **AC**: `grep -n "record-route.ts attempt" src/references/phase-review.md` matches a line inside § Own-lane PR with no recorded route that precedes the line spawning `router` (verify by line number order).
- **AC**: `bun run build` leaves no drift: `git status --porcelain` after build shows only `src/references/phase-review.md` plus generated dist copies of it, and `grep -rl "record-route.ts attempt" skills/ .claude/ | grep phase-review` lists each generated copy.
- **AC**: the new step does not restate `ROUTER_ATTEMPT_LIMIT` semantics: `grep -c "ROUTER_ATTEMPT_LIMIT" src/references/phase-review.md` is at most 1.

## Pareto

Gain 3, Effort 1, Priority 30 (meets the floor).
