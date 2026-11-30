---
issue: #152
plan_base_commit: ad10e424
track: skip
route:
  plan_mode: skip
  task_type: docs
  needs_clarification: false
  needs_design: false
  needs_split: false
  confidence:
    plan_mode: 88
---

# Plan - Issue #152

## Objective

Companion documentation fix for Cursor Pattern B: remove the false "orchestrator gets notifications" assumption and align coordinator turn-flow text with harness reality. No implementation plan required — router dispatched `plan_mode: skip` for deterministic `task_type: docs` edits.

## Touch-Paths

- `src/references/multitask-mode.md`
- `src/agents/coordinator.md`

(Declared at handle; implementer edits `src/` only, then `bun run build` to regenerate derived copies.)

## Why-no-plan

1. **Explicit router dispatch** — `queue.json` entry carries `route.plan_mode: skip` (confidence 88) with all clarify/design/split flags false; orchestrator spawned planner with `track: skip` per ADR-004.
2. **Deterministic docs scope** — `size:s`, two pre-declared touch-paths, no API/schema/config surface (`V-API-01` N/A). Reviewer applies skip-PR compensating control (no public contract drift).
3. **AC map 1:1 to known edits** — issue body specifies: split Claude Code vs Cursor harness notes; qualify/remove "orchestrator gets notifications"; state Cursor coordinator resume responsibility when orchestrator idle with queue work; cross-link P0 **#151** (merged PR #157); align `coordinator.md` Campaign visibility / turn-flow with `multitask-mode.md`.
4. **Sibling context** — **#151** merged the mechanical fix (orchestrator in-turn barrier, Option 1). **#151** plan explicitly scoped coordinator auto-resume and full Pattern B doc rewrite to **#152**; remaining false text at `multitask-mode.md` line 52 is this issue's deliverable, not a planning unknown.
5. **No design alternatives** — docs debt from live campaign stall; single correct wording path, no component boundaries or trade-off matrix needed.

Implementer: execute issue AC directly within touch-paths; no Quick/Standard task breakdown required.

## Rollback

N/A — planner made no code changes. Implementation rollback: revert the docs PR branch commits on `src/references/multitask-mode.md` and `src/agents/coordinator.md`.
