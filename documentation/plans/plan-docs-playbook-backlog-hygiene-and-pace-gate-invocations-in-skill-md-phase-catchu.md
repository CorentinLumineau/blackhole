---
type: plan
summary: "Make the backlog-hygiene and pace-gate playbook invocations runnable as written"
status: archived
outcome: implemented
review_trigger: "on issue-close #2636"
created: 2026-12-20
last_updated: 2026-12-20
issue: "#2636"
---

# Plan - Issue #2636

## Objective
Make two playbook invocations runnable as written: `src/SKILL.md` Phase 0 step 5 (and the matching `forge-sync.md` § Backlog hygiene sentence) names `backlog-hygiene.ts run`; `src/references/phase-catchup.md` step 4 shows the full `pace-gate.ts --current <n> --max <n> --catchup` call with the source of each value. The optional verify check (AC 3) is not planned: it needs a script-usage parser across all `src/**/*.md` and exceeds one small reviewable PR; file it separately.

## Touch-Paths
- `src/SKILL.md`
- `src/references/phase-catchup.md`
- `src/references/forge-sync.md`

plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
None beyond the Touch-Paths: the edits are the documentation.

## Task Steps
1. `src/SKILL.md` line 92: change `bun run scripts/backlog-hygiene.ts` to `bun run scripts/backlog-hygiene.ts run`. **AC**: `grep -n 'backlog-hygiene.ts' src/SKILL.md` shows every call followed by `run`.
2. `src/references/forge-sync.md` § Backlog hygiene (line ~520): same `run` fix, so the two playbooks agree (its own Commands list already names `run`). **AC**: no bare `backlog-hygiene.ts` invocation remains in `src/references/forge-sync.md` (scope `src/references/forge-sync.md`; exemption: the `run|detect|close` Commands list).
3. `src/references/phase-catchup.md` step 4: replace "with `--catchup` appended" by the full call `bun run scripts/pace-gate.ts --current <n> --max <n> --catchup [--usage-file <file>]`, stating `--current` is the planned batch size of this spawn round (0 yields HOLD concurrency 0; use the round's planned count, 1 at the first round) and `--max` is the round's worker cap (`usage-budget.ts` `workers`, else `parallel_max`), per `orchestrator-runtime.md` § Spawn step 1. **AC**: `grep -n 'pace-gate.ts --current' src/references/phase-catchup.md` matches and the text names both value sources.
4. Out of scope, confirmed no action: `pareto-score.ts apply --scores-file` is already documented at `forge-sync.md:502`; `SKILL.md` has no bare `apply`. No `wave-plan.ts` change.
5. Run `bun run build` so generated trees match (CI verifies drift). **AC**: build output diff limited to the three sources' compiled copies.
