---
type: plan
summary: "Name the blocking issue in overlap, migration-slot and hot-file wave holds (#2051)"
status: archived
outcome: implemented
review_trigger: "on issue-close #2051"
created: 2026-12-08
last_updated: 2026-12-08
related: []
---

# Plan - Issue #2051

## Objective
A unit `planWave` holds as `overlap`, `migration-slot` or `hot-file` carries the id of the conflicting peer (`repo#N`) in the hold row `detail`, so the `wave-plan.ts plan` output shows the cause without reading source.

## Touch-Paths
- `scripts/lib/pareto-order.ts`
- `scripts/lib/pareto-order.test.ts`

`scripts/wave-plan.ts` and `scripts/lib/wave-plan.ts` need no change: `scripts/wave-plan.ts:169` already prints `h.detail` and the JSON output carries it.

## Documentation Impact
None - internal planner hold-row detail; `WaveHold.detail` already exists and is documented as an optional string list.

## Task Steps
1. `claimed(repo)` (`scripts/lib/pareto-order.ts:~262`) returns bare `QueueIssue` values, which lose the issue number. Change it to return `{ id, issue }` pairs: for live stamped queue entries use `` `${c.repo}#${key}` `` from `Object.entries(c.issues)`; for already-placed units use `u.id`.
2. At the three hold sites (`~277-279`), find the first conflicting peer with the same predicate (`touchPathsOverlap`, `migration_slot`, hot-file glob match) and call `hold(reason, [peer.id])`. Behavior of which units are held is unchanged.
3. Update the planWave doc comment to state that these holds name the blocking peer in `detail`.

## Task Breakdown
- [ ] **Write failing tests** in `scripts/lib/pareto-order.test.ts`: assert `held` row `detail` equals the blocking id for `overlap` (unit peer and live-stamped peer, near line 389), `migration-slot` (near 399) and `hot-file`. Update the existing `toEqual` at ~482 to expect `detail: ["r#1"]`. — **AC**: a test per reason fails before the change for the missing `detail`.
- [ ] **Implement** step 1-3 above. — **AC**: those tests pass; unit selection assertions in the existing suite are unchanged; no file outside Touch-Paths modified.
- [ ] **Verify** — **AC**: `bun test scripts/lib/pareto-order.test.ts` green and typecheck clean on the touched files, quoted in completion evidence; CI green on the pushed head.
