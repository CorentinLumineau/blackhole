---
issue: 2652
track: quick
task_type: docs
plan_base_commit: 4d3357c80e9028249c929eb7d83305e70e08869d
threat_screen_passed: true
---

# Plan: issue #2652 — stack-parent.ts --plan-touch-paths calls omit the required --queue

## Objective
Every prompt that gives the effective Touch-Paths command uses the form that exits 0: `bun run scripts/stack-parent.ts --queue <abs queue.json> --plan-touch-paths <N>` (`scripts/stack-parent.ts:35` requires `--queue`; `src/references/phase-plan.md:20` already uses this form). Pareto: gain=4 effort=1 priority=40.

## Touch-Paths
- `src/agents/implementer.md` (line 53)
- `src/references/phase-implement.md` (line 160)
- `src/references/audits/01-five-field-contract-plan-compliance.md` (line 6, composed into the reviewer prompt)
- `fixtures/evals/**` (V-EVAL-02 re-record of the fixtures whose composed inputs these prompts are)
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
The three src prompts are the documentation. `documentation/`: none, no live doc carries the command.

## Task Steps
1. Insert `--queue <abs queue.json> ` before `--plan-touch-paths <N>` at the three src sites.
2. `bun run build` to regenerate dist trees; do not hand-edit them.
3. `bun run eval:record --only <id>` for each fixture `verify` reports stale (V-EVAL-02).

## Acceptance Criteria (machine-verifiable)
- **AC1**: `git grep -n 'stack-parent.ts --plan-touch-paths' -- src/` prints nothing.
- **AC2**: `bun run scripts/stack-parent.ts --queue <campaign>/queue.json --plan-touch-paths 2653` exits 0.

## Quality Gate Results (Quick)
- touch_paths_declared: PASS
- schema_baseline: PASS (prose only)
