---
type: plan
summary: "Add a regression test that campaign-record resolve keeps id and answer on earlier owner-decisions rows; the loss itself was fixed in #1747 (issue #2224)"
status: archived
outcome: implemented
review_trigger: "on issue-close #2224"
created: 2026-12-11
last_updated: 2026-12-11
---

# Plan - Issue #2224

## Objective
`campaign-record resolve` must leave earlier `owner-decisions.json` rows byte-identical in `id` and `answer`. The report ran plugin 0.34.0. Current source (`1.8.1`) already preserves unknown row fields: `readDecisions` (`scripts/lib/campaign-status/record.ts:111`) spreads `...d`, added by #1747 (`784d6144a`). The missing piece is a regression test: the only resolve test (`record.test.ts`, "resolve records the PD id and the bare answer") seeds a prior row WITHOUT `id`/`answer`, so it cannot catch the reported loss. Add that test. If it fails against current code, fix the failing path in `readDecisions`/`addDecision`/`writeDecisionsFile`; if it passes, the issue is already fixed and the PR is test-only. Pareto: gain=7 effort=2 priority=63 (>= 30).

## Touch-Paths
- `scripts/lib/campaign-status/record.test.ts`
- `scripts/lib/campaign-status/record.ts` (only if the new test goes red)

No generated dist tree changes expected; if `record.ts` changes, plus all generated dist trees per `scripts/lib/build/targets.ts`.

## Documentation Impact
None - no behavior or public-interface change; the test pins documented existing behavior.

## Task Steps
1. Red/green check first: in `record.test.ts`, next to the "resolve records the PD id" test, add `resolve keeps id and answer on earlier rows`. Seed `owner-decisions.json` with 3 rows that carry `id` and `answer` (e.g. `PD-1`..`PD-3`, plus one extra unknown field), park and resolve a new decision `PD-4` through `runRecord`, then assert `readDecisions(dir)` returns the 3 seeded rows deep-equal to the seed, followed by the new row with `id: 'PD-4'`. Read the raw file as well and assert each earlier row's `id` and `answer` strings are present (not only via the reader).
2. Run `bun test scripts/lib/campaign-status/record.test.ts`. Expected: green (already fixed by #1747). If red, fix the dropped-field path in `record.ts` and keep the test.
3. Run `bun run typecheck` (or the repo's lint/typecheck script) on the touched files.
4. In the PR body, state that the fix landed in #1747 and this adds the missing regression coverage; use `Closes #2224`.

## Acceptance Criteria
- **AC**: `bun test scripts/lib/campaign-status/record.test.ts` passes, including the new test, which fails if `readDecisions` drops `id`/`answer` from any earlier row (verify by temporarily deleting the `...d` spread: the test must go red).
- **AC**: after `resolve`, every earlier row in the raw `owner-decisions.json` equals its pre-resolve value (same `id`, `answer`, and unknown fields).
