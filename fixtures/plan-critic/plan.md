---
issue: #9001
plan_base_commit: 5cd942c25c3da8ed9b39f46e270f9e699bcfd47b
track: standard
---

# Plan - Issue #9001

## Objective

`bun run doctor` saves its result to `.blackhole/doctor.json`, so a later session can read whether the host was healthy.

## Touch-Paths

- `scripts/doctor.ts`
- `scripts/lib/atomic-json.ts` (new)
- `scripts/lib/atomic-json.test.ts` (new)
- `scripts/doctor.test.ts`

## Codebase Conventions

- Scripts keep file access in `scripts/lib/`; the entry point only wires it.
- No helper writes JSON through a temporary file yet, so this plan adds one.

## Database/API Schema Changes

- New file `.blackhole/doctor.json`: `{ "at": <ISO time>, "ok": <boolean>, "checks": [...] }`.

## Task Breakdown

- [ ] T1: Add `writeJsonThroughTemp(path, value)` in `scripts/lib/atomic-json.ts`: write `<path>.tmp`, then rename it. **AC**: `bun test scripts/lib/atomic-json.test.ts` passes, with a test that no `.tmp` file is left.
- [ ] T2: Call it at the end of `scripts/doctor.ts` with the result. When the write fails, handle the error appropriately. **AC**: `bun test scripts/doctor.test.ts` passes, with a test that reads `.blackhole/doctor.json` after a run.

## Execution Strategy & Stop Conditions

- If the doctor result has no serializable form, stop and return the plan.
