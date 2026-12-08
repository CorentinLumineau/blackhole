---
type: plan
status: archived
outcome: implemented
summary: "Plan to stop a stale dispatch stamp on a merged or closed queue entry from holding new waves as overlap, in planWave and forge sync"
review_trigger: "on issue-close #2049"
created: 2026-12-08
last_updated: 2026-12-08
issue: 2049
---

# Plan - Issue #2049

## Objective

`planWave` (`scripts/lib/pareto-order.ts`, the `claimed(repo)` helper, lines 265-268) counts every queue entry with a `dispatch` stamp as a live claim, so a `merged`/`closed` entry whose stamp survived (issue #2040 case) holds new units with `overlap`, `migration-slot` or `hot-file`. Fix: (1) `claimed` ignores entries whose status is in `DONE_STATUSES`; (2) forge sync drops `dispatch` when it moves an entry to `merged`/`closed`. Note: the issue names `scripts/lib/wave-plan.ts` but `claimed` lives in `pareto-order.ts`; Touch-Paths below are corrected (V-SCOPE-02).

## Touch-Paths

- `scripts/lib/pareto-order.ts`
- `scripts/lib/pareto-order.test.ts`
- `scripts/lib/forge-sync.ts`
- `scripts/lib/forge-sync.test.ts`

## Task Steps

1. **Red tests**. In `pareto-order.test.ts` (near the "live dispatch stamps" test, ~line 325) add a test: a `merged` entry with `touch_paths: ['scripts/**']`, `migration_slot: true` and a `dispatch` stamp, plus a ready `fresh()` issue with `touch_paths: ['scripts/lib/x.ts']`, `migration_slot: true`: the ready issue is in `units`, no `overlap`/`migration-slot`/`hot-file` hold. Repeat for `closed` and for the no-stamp case. In `forge-sync.test.ts` (near the merged case, ~line 153) add: an in-flight entry carrying `dispatch` that forge sync moves to `merged` (and one to `closed`) comes out with no `dispatch` key.
2. **Fix planWave**. In `claimed`, change the stamp filter to `i.dispatch && !DONE_STATUSES.includes(i.status ?? '')`. `DONE_STATUSES` is already imported (line 1). Scope: only the `claimed` peer set; the slot-pool subtraction of live stamps stays as is, unless the red test shows it also counts a done entry, in which case apply the same filter there. The AC says "with or without a stamp": a done entry without a stamp is never in `claimed`, so no further change is needed (confirm with the unstamped test).
3. **Fix forge sync**. At `forge-sync.ts:296`, build the done entry without `dispatch`: destructure `const { dispatch: _stamp, ...rest } = entry;` then `issues[key] = { ...rest, status, phase: 'done', pr }`. No other transition (`blocked`, `ready`) changes.
4. Verify locally: typecheck, then the two test files only (`pareto-order.test.ts`, `forge-sync.test.ts`) through `with-test-lock`; push and read CI for the rest.

## Acceptance Criteria

- **AC1**: a queue entry with status `merged` or `closed`, stamped or not, never causes `overlap`, `migration-slot` or `hot-file` on another unit; proven by the new `pareto-order.test.ts` tests (red before the fix, green after).
- **AC2**: `forge-sync.ts` clears `dispatch` on a move to `merged` or `closed`; proven by the new `forge-sync.test.ts` tests.

## Codebase Conventions

- `DONE_STATUSES` (`scripts/lib/campaign-status/queue.ts`) is the single done-status set; reuse it, never inline `'merged' || 'closed'` (V-INT-02).
- Destructure-omit is how this file drops keys (see `const { ...rest } = entry` at forge-sync.ts:314).

## Documentation Impact

None - internal scheduler and sync fix, no public API or doc change.

## Notes

The diagnostic half (an `overlap` hold naming its issue) is a separate issue; out of scope here. Pareto: gain 5, effort 3, priority 40 (>= 30).
