---
type: plan
summary: "Prompts call stack-parent.ts --plan-touch-paths with the required --queue flag (issue #2652)"
status: archived
outcome: implemented
review_trigger: "on issue-close #2652"
created: 2026-12-21
last_updated: 2026-12-21
---

# Plan - Issue #2652: stack-parent.ts --plan-touch-paths calls omit the required --queue

## Objective
Every prompt that gives the effective Touch-Paths command uses the form that exits 0: `bun run scripts/stack-parent.ts --queue <abs queue.json> --plan-touch-paths <N>` (`scripts/stack-parent.ts:35` requires `--queue`; `src/references/phase-plan.md:20` already uses this form). Pareto: gain=4 effort=1 priority=40.

## Touch-Paths
- `src/agents/implementer.md` (line 53)
- `src/references/phase-implement.md` (line 160)
- `src/references/audits/01-five-field-contract-plan-compliance.md` (line 6, composed into the reviewer prompt)
- `fixtures/evals/**` (V-EVAL-02 re-record of the fixtures whose composed inputs these prompts are)
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
The three src prompts are the documentation. `documentation/`: no live doc carries the command; only this plan is added (carried from `.blackhole/staged/2652/`).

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
