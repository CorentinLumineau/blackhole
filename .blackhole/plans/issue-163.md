---
issue: #163
plan_base_commit: 6407fd3
track: skip
route:
  plan_mode: skip
  task_type: bugfix
  needs_clarification: false
  needs_design: false
  needs_split: false
  confidence:
    plan_mode: 90
---

# Plan - Issue #163

## Objective

Add the Option C **negative path** unit test for `campaign-resume-signal`: when a worker stops with ready work still in the queue but **no** in-flight workers (no `stale_barrier`), the hook must return `action: none` and must **not** write `.blackhole/resume-request.json`. No full implementation plan required — router dispatched `plan_mode: skip` for this `size:xs` discovery test gap from PR #161 review.

## Touch-Paths

- `scripts/campaign-resume-signal.test.ts`

(Declared at handle; implementer adds one negative-path test case within this file only.)

## Why-no-plan

1. **Explicit router dispatch** — `queue.json` entry carries `route.plan_mode: skip` (confidence 90) with all clarify/design/split/research/investigation flags false; orchestrator spawned planner with `track: skip` per ADR-004.
2. **Deterministic test scope** — `size:xs`, single pre-declared touch-path, no API/schema/config surface (`V-API-01` N/A). Reviewer applies skip-PR compensating control (test-only delta).
3. **AC map 1:1 to one test case** — issue body specifies the exact scenario: worker completes, ready work remains, empty in-flight workers → `action: none`, no `resume-request.json`. Mirrors positive `stale_barrier` paths already covered by PR #161 (`#154` epic).
4. **Sibling context** — PR #161 merged Option C hybrid resume bus (`scripts/campaign-resume-signal.ts` + fixtures). This issue closes the F-pending review gap (Priority 72) for the non-barrier stop path; no design alternatives or component boundaries.
5. **Existing test patterns** — sibling discovery issues **#162** / **#164** share the same file and skip-track dispatch; implementer copies established fixture/hook invocation style from merged resume-signal tests.

Implementer: execute issue AC directly within the touch-path; no Quick/Standard task breakdown required.

## Rollback

N/A — planner made no code changes. Implementation rollback: revert the PR branch commit(s) on `scripts/campaign-resume-signal.test.ts`.
