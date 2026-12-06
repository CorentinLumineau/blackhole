---
type: plan
summary: "Plan for issue 2009: under catchup a NO-SPAWN at the 5h caps becomes PACE-WAIT with the five-hour reset as wake_at, run mode unchanged"
status: archived
outcome: implemented
review_trigger: "on issue-close #2009"
created: 2026-12-06
last_updated: 2026-12-06
---

# Plan: issue 2009 — catchup NO-SPAWN waits with a wake

## Objective
Under catchup (`usage-budget.ts --floor`), a `NO-SPAWN` verdict from the 5h `no_spawn_at` cap returns `PACE-WAIT` with `wake_at` = the five-hour window reset, so the run drains and wakes (#1998 §5 "wait and resume") instead of idling with no wake. Run mode (non-catchup) `workersAllowed` is untouched. One PR, `Closes #2009`. Pareto: Gain 7, Effort 3, Priority 7 x 8 = 56 (>= 30).

Design choice (mapping, not a new `wake_at` in `workersAllowed`): the catchup path is `workersAtFloor` (`scripts/lib/catchup.ts:173`, which calls `workersAllowed` and returns any non-GO verdict as is). A `NO-SPAWN` is a usage-percentage cap that only falls when the five-hour window rolls, so the earliest moment a chain fits is `five.resets_at`, the same wake `STOP-WORKERS` already carries. Mapping there leaves run mode byte-identical (AC3) and reuses the existing `PACE-WAIT` drain-and-wake path (`orchestrator-runtime.md` row, `phase-stop.md` § Usage stop) with no new verdict handling (`V-KISS-01`, `V-INT-04`).

## Touch-Paths
- `scripts/lib/catchup.ts` (`workersAtFloor`: map `NO-SPAWN` to `PACE-WAIT` with the five-hour reset as `wake_at`)
- `scripts/lib/catchup.test.ts` (failing-first test; update the `'the 5h caps still come from the preset'` assertion at line 168)
- `scripts/usage-budget.test.ts` (CLI `--floor` test at line 336 now `PACE-WAIT` with `wake_at`; add the run-mode `NO-SPAWN` still has `wake_at: null` proof)
- `src/references/phase-catchup.md` (step 4 table row `NO-SPAWN`, `STOP-WORKERS`)
- `src/references/orchestrator-runtime.md` (Spawn step 1 verdict table, the `NO-SPAWN` row at line 81)
- plus all generated dist trees per `scripts/lib/build/targets.ts`
- Scope note: the issue's hints name `scripts/lib/usage-budget.ts` and `scripts/usage-budget.ts`, but the catchup verdict is decided in `scripts/lib/catchup.ts`; those two are listed in the queue entry and stay untouched unless the implementer finds a need (then amend per `orchestrator-dispatch.md` § Spawn-Time Touch-Paths Amendment). `scripts/lib/catchup.ts` and `scripts/lib/catchup.test.ts` are the paths to add to the queue entry's `touch_paths`.
- Not touched: pinned-floor detection, the pace-gate test, `workersAllowed` (run mode).

## Documentation Impact
`src/references/phase-catchup.md` and `src/references/orchestrator-runtime.md` change (the two the issue names). No ADR, no `ARCHITECTURE.md` change, no new doc.

## Task Steps
1. Baseline: run `scripts/lib/catchup.test.ts` and `scripts/usage-budget.test.ts` once, scoped, through `with-test-lock`; quote pass counts.
2. Failing tests first:
   - `catchup.test.ts`: with a five-hour reading at or above `five_hour.no_spawn_at` and below `stop_workers_at`, `workersAtFloor` returns `verdict: 'PACE-WAIT'`, `workers: 0`, `wake_at === five_hour.resets_at`, and a reason naming the five-hour cap.
   - `usage-budget.test.ts`: the `--floor` run at line 336 expects `PACE-WAIT` and `wake_at` equal to the five-hour `resets_at`; the plain (non-`--floor`) case `['NO-SPAWN', usageJson(85, 10), 'NO-SPAWN']` (line 34) stays and additionally asserts `wake_at` is `null` (run mode unchanged).
3. Implement in `workersAtFloor` after the `workersAllowed` call (line 173-174): when `verdict.verdict === 'NO-SPAWN'` and a current five-hour window exists (`five`), return `{ ...verdict, verdict: 'PACE-WAIT', wake_at: five.resets_at, reasons: [`${verdict.reasons[0]}: waiting for the five-hour reset`, ...rest] }`. `STOP-WORKERS` and every other non-GO verdict keep returning as is.
4. Docs: `phase-catchup.md` step 4 table — move `NO-SPAWN` into the `PACE-WAIT` description (arm a wake at the five-hour reset) and leave `STOP-WORKERS` with the 5h wake; `orchestrator-runtime.md:81` — state that `NO-SPAWN` has no wake in run mode only, and under catchup it arrives as `PACE-WAIT` with `wake_at`. Both state the same behaviour as the code.
5. Scout: one improvement inside the diff boundary, with an Improvement Record.

## Task Breakdown
- [ ] **TDD Baseline**: run the two touched suites scoped before editing. — **AC**: pass counts for `scripts/lib/catchup.test.ts` and `scripts/usage-budget.test.ts` quoted in the completion evidence.
- [ ] **Failing tests**: add the catchup `NO-SPAWN` to `PACE-WAIT` tests and the run-mode `wake_at: null` assertion (`V-TEST-01/02`). — **AC**: the new catchup assertions fail before the change (verdict `NO-SPAWN`, `wake_at` null) and the run-mode assertion passes before and after.
- [ ] **Implement**: the mapping in `workersAtFloor` only. — **AC**: tests above green; `git diff --stat` shows no change to `workersAllowed` or `scripts/lib/usage-budget.ts`.
- [ ] **Docs**: update the two reference rows. — **AC**: `grep -n 'NO-SPAWN' src/references/phase-catchup.md src/references/orchestrator-runtime.md` shows no row claiming a catchup `NO-SPAWN` has no wake; both rows describe the same behaviour as step 3.
- [ ] **Build outputs**: regenerate generated trees. — **AC**: `bun run build` leaves no uncommitted drift in the trees `scripts/lib/build/targets.ts` lists (CI `verify` green).
- [ ] **Verify**: lint/typecheck changed files and the two focused specs; CI runs the full suites. — **AC**: focused specs green, CI head green quoted.

## Sprint Contract
Per-task ACs above; done = focused specs green, CI green on the pushed head, no file outside Touch-Paths (plus the two catchup paths added by amendment).
