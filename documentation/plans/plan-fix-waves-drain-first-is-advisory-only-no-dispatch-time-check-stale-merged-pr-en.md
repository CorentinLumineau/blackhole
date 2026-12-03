---
type: plan
summary: "Plan for issue #1785: dispatch-time pareto-order --check-batch refusing a fan-out that skips drain work"
status: archived
outcome: implemented
review_trigger: "on issue-close #1785"
created: 2026-12-03
last_updated: 2026-12-03
---


# Plan - Issue #1785

## Objective
Close the remaining gap of #1785: the drain-first order from #1768/#1770 is advisory, and a main-chat fan-out is never checked against it. Add a dispatch-time batch check (`checkBatch` and `pareto-order.ts --check-batch <n,...> [--light-only]`) that exits 1, naming the new issues and the skipped spawnable drain items, and name it as a mandatory spawn step in the playbooks. Gaps 2 (stale merged/closed PR entries) and 4 (LGTM-unmerged PRs) are already covered on main by `drainStep` (#1806, #1787) and the `merge-gate`/`fix-metadata` actions; this plan adds nothing for them.

## Touch-Paths
- `scripts/lib/pareto-order.ts`
- `scripts/lib/pareto-order.test.ts`
- `scripts/pareto-order.ts`
- `scripts/pareto-order.test.ts`
- `src/references/orchestrator-runtime.md`
- `src/references/claude-code-native.md`
- `src/references/phase-loop.md`

Plus all generated dist trees per `scripts/lib/build/targets.ts`.

## Documentation Impact
`src/references/orchestrator-runtime.md` § Spawn, `claude-code-native.md` and `phase-loop.md` step 2 carry the new mandatory step. No ADR, `ARCHITECTURE.md` or `documentation/INDEX.md` change from the plan itself; the review artifact is carried by the PR.

## Critical Files
- `scripts/lib/pareto-order.ts`
- `scripts/pareto-order.ts`

## Codebase Conventions
- Pure ordering logic lives in `scripts/lib/pareto-order.ts` and reuses `drainStep` and `orderReady`; the CLI in `scripts/pareto-order.ts` only parses flags (`parseFlags`/`unknownFlagKeys` from `scripts/lib/argv-flags.ts`, `V-ARGV-01`) and reads `queue.json` read-only (single writer invariant).
- Exit codes: 0 ok, 1 refused (reason on stderr), 2 malformed usage, as for `--require-scored`.
- Playbook prose edits go in `src/references/*.md` only; dist trees are build output.
- Tests are bun:test, colocated `*.test.ts`; CI runs them (no local runs).

## Database/API Schema Changes
None. New CLI flags `--check-batch` and `--light-only` are additive; `checkBatch(issues, batch, lightOnly?)` returns `{ ok, offenders, skipped }`.

## Execution Strategy & Stop Conditions
- If `drainStep` cannot express "spawnable worker step" without changing its return shape, stop and file a follow-up rather than widening it.
- If `--check-batch` changes the output of the existing no-flag batch selection, revert the CLI change.

## Task Breakdown
- [ ] **Write failing tests**: `checkBatch` unit tests and CLI `--check-batch` tests. — **AC**: tests refuse a new issue while a spawnable drain item is left out (`{ ok: false, offenders: [1, 2], skipped: [5] }`); accept a batch holding the drain item or with no spawnable drain item; a merged-state `pr_facts` or `merged` entry is not a drain item; CLI exits 1 with `#1` and `#5` in stderr.
- [ ] **Implement `checkBatch`** in `scripts/lib/pareto-order.ts`. — **AC**: offenders are batch members with no `drainStep`; skipped are `orderReady` items whose step kind is `worker`, not in the batch; `ok` is false only when both lists are non-empty.
- [ ] **Light-only mode**. — **AC**: with `lightOnly`, a heavy worker drain step does not count as skipped, a light one does (unit test for both).
- [ ] **CLI flag** in `scripts/pareto-order.ts`. — **AC**: `--check-batch 5,1` prints `[5,1]` and exits 0 when satisfied; `--check-batch x` exits 2; `--light-only` is honoured; unknown-flag list includes both new flags.
- [ ] **Playbooks**. — **AC**: `orchestrator-runtime.md` § Spawn, `claude-code-native.md` and `phase-loop.md` step 2 each name `scripts/pareto-order.ts --check-batch` as a mandatory pre-spawn step, with `--light-only` when the resource gate defers.
- [ ] **Verify**. — **AC**: CI on the PR head is green (quote job name and status); no file outside Touch-Paths and generated trees modified.

## Quality Gate Results
| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | PASS |
| `ac_mapping` | PASS |
| `critical_files_exist` | PASS |
| `mitigation_concrete` | PASS |
| `ac_sweep_conflict` | PASS |
| `ac_sweep_scope` | PASS |
| `touch_paths_ssot_gap` | PASS |
