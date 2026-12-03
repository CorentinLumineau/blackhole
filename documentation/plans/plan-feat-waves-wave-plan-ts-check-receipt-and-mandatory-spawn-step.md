---
type: plan
summary: "Plan for wave-plan.ts check, the wave receipt and the mandatory spawn step (issue #1789, slice S4 of #1785)"
status: archived
outcome: implemented
review_trigger: "on issue-close #1789"
created: 2026-12-03
last_updated: 2026-12-03
related: [documentation/plans/plan-feat-waves-planwave-route-chain-table-and-wave-plan-ts-plan.md]
---

# Plan - Issue #1789

## Objective

Slice S4 of the #1785 wave-plan redesign (owner-approved 2026-12-02). A spawn batch is judged
before it is spawned: `wave-plan.ts check --proposal` runs the pure `checkProposal` (R1-R5) over the
same inputs `planWave` uses, prints the expected plan on a refusal, and on acceptance writes
`.blackhole/wave-receipt.json` into every covered campaign dir. `pace-log.ts --receipt` records the
round from that receipt. The Spawn playbooks name the step and V-GATE-01 pins its marker.
The state-write binding to the receipt (V-WAVE-02) is S5 and out of scope.

Pareto: gain=5, effort=4, priority=35 (>= 30).

## Design decisions

1. **One implementation of drain-first.** R2 calls `checkBatch` per repo; the expected plan is
   `planWave` itself. `planWave` gains an optional `skip` list of unit ids so R3 can compare a
   proposal that declares skips against the plan without them.
2. **R3 is a prefix test** over the fill order (planned units, then units that found no slot).
   Only `clarify-pending`, `owner-instruction` and `peer-claim` excuse a passed-over unit.
3. **R4** is the slot count plus the units `planWave` defers (`resource-defer`, `test-slots`).
4. **R5** requires the proposal's `chain` to equal the unit's `ROUTE_CHAINS` chain; a missing chain
   is a refusal, so passing the plan output verbatim is the easy path.
5. **Exit codes**: 0 ok, 1 refused (violations and the expected plan on stderr), 2 usage, 3 cannot
   check (queue unreadable or a gate missing for a heavy step; never read as clear).
6. **Receipt**: `{receipt_id, inputs_digest, units, actions, held, slots, at}`; `receipt_id` is the
   sha256 of the inputs digest and the approved set (the time is not in it), so S5 can recompute it.
   Written with `writeJsonAtomic` into each `--campaign-dir`.

## Touch-Paths

- `scripts/wave-plan.ts`, `scripts/lib/wave-plan.ts`, `scripts/lib/pareto-order.ts` (`skip`)
- `scripts/pace-log.ts`, `scripts/lib/pace-log.ts`
- `scripts/checks/agents.check.ts`, `scripts/lib/spawn-step.ts` (the marker check, kept out of `agents.check.ts` for its file budget)
- `scripts/lib/build/facts.ts` (`VCODE_TABLE_ROW_COUNT` for the new V-code row)
- `scripts/lib/state-branch.ts` and its test (`wave-receipt.json` is a per-machine file)
- tests beside each of the above and `scripts/verify.agents.test.ts`
- `src/references/` (`orchestrator-runtime.md`, `claude-code-native.md`, `project-thread-mode.md`,
  `multitask-mode.md`, `blackhole-state.md`, `blackhole-vcodes.md`) and the generated trees

## Red-first tests

- Wave-3 replay (2 fix rounds, 5 other open PRs, 5 new issues): exit 1 naming the drain items.
- Wave-4 replay (resource defer, promote pending on 2 LGTM PRs, 4 router units): refused; the light
  drain proposal passes.
- Generic chain on a `needs_design` issue: R5.
- Deleting the playbook marker fails `agents.check`.
