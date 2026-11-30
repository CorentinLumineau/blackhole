---
issue: #165
plan_base_commit: 6407fd30
track: skip
route:
  plan_mode: skip
  task_type: bugfix
  needs_clarification: false
  needs_design: false
  needs_split: false
  confidence:
    plan_mode: 91
---

# Plan - Issue #165

## Objective

Add the **negative path** test for `campaign-resume-signal`: when the orchestrator stops with an **empty queue** and an **empty checkpoint** (no work remains), the hook must **not** emit a doorbell (`followup_message`) and must **not** write `.blackhole/resume-request.json`. No full implementation plan required — router dispatched `plan_mode: skip` for this `size:xs` discovery test gap from PR #161 review (Priority 45).

## Touch-Paths

- `scripts/campaign-resume-signal.test.ts`

(Declared at handle; implementer adds one negative-path test case within this file only.)

## Why-no-plan

1. **Explicit router dispatch** — `queue.json` entry carries `route.plan_mode: skip` (confidence 91) with all clarify/design/split/research/investigation flags false; orchestrator spawned planner with `track: skip` per ADR-004.
2. **Deterministic test scope** — `size:xs`, single pre-declared touch-path, no API/schema/config surface (`V-API-01` N/A). Reviewer applies skip-PR compensating control (test-only delta).
3. **AC map 1:1 to one test case** — issue body specifies the exact scenario: orchestrator stop with empty queue/checkpoint → no doorbell. Complements positive resume paths from merged PR #161 (`#154` epic) and sibling negative tests **#163** / **#164** in the same file.
4. **Discovery finding context** — deferred from PR #161 review; closes coverage for the campaign-complete stop path where `evaluateResume` must return `action: none` and produce no resume side effects.
5. **Existing test patterns** — implementer copies established fixture/hook invocation style from merged `campaign-resume-signal` tests; assert absent `resume-request.json`, absent doorbell stdout, and `action: none` (or equivalent exit-0 no-op) when queue has no ready/in-flight work and checkpoint is empty.

Implementer: execute issue AC directly within the touch-path; no Quick/Standard task breakdown required. Run `bun test scripts/campaign-resume-signal.test.ts` (requires merged **#154** artifacts on branch).

## Rollback

N/A — planner made no code changes. Implementation rollback: revert the test additions on the issue branch.
