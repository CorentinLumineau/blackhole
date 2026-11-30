---
issue: #164
plan_base_commit: 6407fd30
track: skip
route:
  plan_mode: skip
  task_type: feature
  needs_clarification: false
  needs_design: false
  needs_split: false
  confidence:
    plan_mode: 90
---

# Plan - Issue #164

## Objective

Add CLI-level tests for `runHook` fail-open paths in `campaign-resume-signal.ts` (malformed stdin JSON, empty stdin, top-level catch — all exit 0, no doorbell). No implementation plan required — router dispatched `plan_mode: skip` for deterministic test-only coverage deferred from PR #161 review.

## Touch-Paths

- `scripts/campaign-resume-signal.test.ts`

## Why-no-plan

1. **Explicit router dispatch** — `queue.json` entry carries `route.plan_mode: skip` (confidence 90) with all clarify/design/split/investigation flags false; orchestrator spawned planner with `track: skip` per ADR-004.
2. **Deterministic test-only scope** — `size:xs`, single pre-declared touch-path, no public API/schema/config surface (`V-API-01` N/A). Reviewer applies skip-PR compensating control (no contract drift).
3. **AC maps 1:1 to known `runHook` contract** — parent **#154** (merged PR #161) implements fail-open semantics in `runHook`: empty/malformed stdin and top-level catch all `return 0` without writing `resume-request.json` or emitting `{ followup_message: ... }`. Issue body names exactly three CLI scenarios to assert.
4. **Discovery finding context** — ledger `F-00017` (V-TEST, priority 48) deferred this gap from PR #161 review; sibling issues **#163** / **#165** cover adjacent test cases in the same file — no cross-issue design decisions remain.
5. **No design alternatives** — behavior is fixed; work is subprocess/CLI test harness coverage only. Implementer adds a `describe('runHook CLI fail-open')` block (or equivalent) invoking `bun run scripts/campaign-resume-signal.ts --hook --campaign-dir <tmp>` with piped stdin, asserting exit code 0, absent doorbell stdout, and no `resume-request.json` side effects.

Implementer: execute issue AC directly within touch-path; run `bun test scripts/campaign-resume-signal.test.ts` (requires merged **#154** artifacts on branch).

## Rollback

N/A — planner made no code changes. Implementation rollback: revert the test additions on the issue branch.
