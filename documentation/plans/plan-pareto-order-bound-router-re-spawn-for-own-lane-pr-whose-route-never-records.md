---
type: plan
summary: "Plan for issue 2624: bound the router re-spawn loop for an own-lane PR whose route never records (router_attempts counter, park at 2)"
status: archived
outcome: implemented
review_trigger: "on issue-close #2624"
created: 2026-12-20
last_updated: 2026-12-20
related: []
---

# Plan: issue 2624

## Objective
Bound the router re-spawn loop in `drainStep` (`scripts/lib/pareto-order.ts:73` on `blackhole/issue-2617`, `if (!issue.route) return worker('router', 'light')`). When the router returns but `record-route.ts` never runs, every turn emits `router` again. Add a `router_attempts` counter on the queue entry and park after `ROUTER_ATTEMPT_LIMIT = 2` spawns, mirroring `planAttempt`/`PLAN_ATTEMPT_LIMIT` in `scripts/lib/record-adoption.ts:23,86-93`. Depends on #2617 (PR #2621, unmerged): the `!issue.route` router step does not exist on `origin/main`; implement on top of that branch or after it merges.

## Touch-Paths
- `scripts/lib/pareto-order.ts`
- `scripts/lib/pareto-order.test.ts`
- `scripts/lib/campaign-status/types.ts`
- `scripts/lib/record-route.ts`
- `scripts/lib/record-route.test.ts`
- `scripts/record-route.ts`
- `src/references/queue-dag.md`

plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
`src/references/queue-dag.md` (notes token list and drain-step table): the router step now parks after N spawns. No other doc affected.

## Task Steps
1. Red-first tests. `pareto-order.test.ts`: an own open PR with no route and `router_attempts` 0 or 1 -> `worker('router','light')`; with `router_attempts: 2` and the parking note -> `held('owner')`. `record-route.test.ts`: `attempt --issue N` increments `router_attempts`, writes note `awaiting-user: router never recorded a route` at the limit, refuses an entry that already has a route; a successful route record clears `router_attempts`. **AC**: `bun test scripts/lib/pareto-order.test.ts scripts/lib/record-route.test.ts` passes the new cases.
2. Add `router_attempts?: number` to `QueueIssue` (`campaign-status/types.ts`); add `ROUTER_ATTEMPT_LIMIT = 2` and an `attempt` subcommand in `record-route.ts` (reuse the `withEntry`-style atomic write used by `record-adoption.ts`, no new writer). **AC**: unknown-issue and has-route cases exit non-zero with a REFUSE message.
3. Make `drainStep` return `held('owner')` when `router_attempts >= 2` (the note token `awaiting-user` already matches `OWNER_GATE`, so no new regex). **AC**: drainStep on that entry equals `held('owner')`; below the limit unchanged.
4. Document in `queue-dag.md` that the orchestrator runs `record-route.ts attempt` on each router spawn for a drain entry. **AC**: `grep -c "record-route.ts attempt" src/references/queue-dag.md` >= 1.

## TDD Test List
- drainStep: attempts 0, 1 -> router; attempts 2 -> held owner; route present -> never router
- attempt: increments, parks at limit, refuses routed entry, refuses unknown issue
- record route: clears `router_attempts`

## Quality Gate
Quick track. Pareto: gain 4, effort 3, priority 32 (>= 30). depends_on: #2617 (PR #2621, branch `blackhole/issue-2617`).
