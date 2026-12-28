---
type: plan
summary: "[Kaizen] Extract bounded stream collector and kill-timeout helpers out of 124-line runGhAsync"
status: archived
outcome: implemented
review_trigger: "on issue-close #3355"
created: 2026-12-25
last_updated: 2026-12-25
issue: "#3355"
track: skip
route: {"task_type":"refactor","plan_mode":"skip","security_review_required":false}
---

# Plan - Issue #3355

## Objective
Issue #3355 needs no implementation plan: its route is `plan_mode: skip` (`task_type: refactor`), and it asks for the bounded stream collector and the kill-timeout escalation to be extracted from the 124-line `runGhAsync` in `scripts/lib/forge-adapter/cli.ts`, without changing its public signature or concurrency semantics.

## Touch-Paths
N/A — skip track makes no code changes.

## Why-no-plan
This record was written after the implementation; it is not a plan that preceded the code.

- **Implementation**: PR #3364, branch `claude/issue-3355`, head `6c41a2fe46a0f5230267ca2f188832a793362f3b`. This lane wrote the code.
- **What it does**: `cli.ts` gains two private helpers, `collectBounded` (the buffering and overflow check shared by stdout and stderr) and `armKillTimeout` (`SIGTERM`, then `SIGKILL` after the grace period). `runGhAsync` releases the concurrency slot and clears the timer in one `finally` block and is 43 lines at the head. The `ENOBUFS` error is built by a new `forgeOutputOverflow` in `spawn.ts`, which the synchronous result check there now uses too. The signature of `runGhAsync` is unchanged.
- **Escalation change**: a pending `SIGKILL` timer is now cleared on the child's `error` or `close`, in place of the former `exited` flag check when it fired.
- **Source files**: `scripts/lib/forge-adapter/cli.ts`, `scripts/lib/forge-adapter/spawn.ts`, plus the generated dist trees.
- **Specs**: `scripts/lib/forge-adapter/cli.test.ts` gains cases for the buffer limit, separate stdout and stderr counts, output returned on timeout, no signal to a child that ended in time or when `timeoutMs` is 0, and slot release after overflow, timeout and spawn failure; the SIGKILL case now runs for both `close` and `error`.

## Rollback
N/A — this record changes no code. The code change is carried by PR #3364.
