---
type: plan
summary: "Quick-track plan: derive OWNER_GATE's park token from PARK_REASON so drainStep, readyHold and the wave plan hold an entry parked with awaiting-owner-on-return"
status: archived
outcome: implemented
review_trigger: "on issue-close #2158"
created: 2026-12-10
last_updated: 2026-12-10
issue: #2158
---

# Plan - Issue #2158

## Objective

`drainStep` and `readyHold` (`scripts/lib/pareto-order.ts:52,70`) must hold an entry whose notes
carry `awaiting-owner-on-return`, the note `askOrPark` writes, so the wave plan offers no review or
fix-round unit for a PR that waits on the owner.

Root cause: `OWNER_GATE` (`pareto-order.ts:26`) is a hand-typed token list that never learned the
park token. The token already has one SSOT: `PARK_REASON` in
`scripts/lib/campaign-status/pending-decisions.ts:15`, the value `park` writes
(`decision-parking.md:53`). The fix derives the park token in `OWNER_GATE` from `PARK_REASON`
instead of typing a second copy (V-INT-02, V-DRY-01). `OWNER_GATE` keeps its other three tokens;
migrating them is out of scope.

Pareto: Gain 6, Effort 1, Priority 6 x (11 - 1) = 60 (>= 30). Rulings ledger (revision 9): no
conflicting `active` ruling.

## Touch-Paths

- `scripts/lib/pareto-order.ts`
- `scripts/lib/pareto-order.test.ts`
- plus all generated dist trees per `scripts/lib/build/targets.ts` (only if `scripts/**` is mirrored; no source under `src/**` changes)

## Documentation Impact

None — `queue-dag.md` § notes already lists `awaiting-owner-on-return` as an owner-parked token;
this change makes the code match the documented behavior. The durable plan is staged and carried
by the implementer (manifest-authorized).

## Composition with the approved #2141 plan

`.blackhole/plans/issue-2141.md` Task 2 adds an adoption branch to `drainStep` whose step 2 reads
"`OWNER_GATE`, or `awaiting-owner-on-return` -> `held('owner')`" and matches the park token with an
adoption-local constant. This change edits only the `OWNER_GATE` constant line (+ one import), a
different hunk from #2141's inserted branch, so the two merge without textual conflict in either
order. After this lands, `OWNER_GATE` already covers the park token, so #2141's adoption-local
constant is redundant: its implementer should test `OWNER_GATE` alone in step 2 and drop the
extra constant (V-DRY-01). Its AC test "`awaiting-owner-on-return` -> held `owner`" stays valid.
If #2141 lands first, this change still applies unchanged and the implementer then removes the
local constant in the same hunk (touch-path already shared).

## Task Breakdown

- [ ] **Task 1 (red)**: in `scripts/lib/pareto-order.test.ts` add, importing `PARK_REASON` from
  `./campaign-status/pending-decisions.ts`:
  - to the `drainStep` table (near `:93`): `['3 awaiting-owner-on-return', openPr({ status: 'blocked', notes: PARK_REASON }), held('owner')]`;
  - a `readyHold` case: `readyHold(ready({ notes: PARK_REASON }))` is `'owner'`;
  - a `planWave` case beside `:285`: an `openPr({ notes: PARK_REASON })` entry plus a fresh one yields no unit for the parked issue and `reasonOf(plan, 1)` is `'owner'`.
  Run the file and confirm all three fail before any production edit.
  — **AC**: `bun test scripts/lib/pareto-order.test.ts` shows exactly those three new cases failing (red) on `2880e69da`'s `pareto-order.ts`.
- [ ] **Task 2 (green)**: in `pareto-order.ts` import `PARK_REASON` from
  `./campaign-status/pending-decisions.ts` and change the `OWNER_GATE` line to
  `new RegExp(\`awaiting-user|awaiting-plan|linked-pr-landed|\${PARK_REASON}\`)`. No other line changes.
  — **AC**: `bun test scripts/lib/pareto-order.test.ts` passes; `drainStep({status:'blocked',pr:9,notes:'awaiting-owner-on-return'})` equals `{kind:'held',reason:'owner',weight:null}`; `grep -c "awaiting-owner-on-return" scripts/lib/pareto-order.ts` prints `0` (no second literal copy; scope: that one file, no exemptions).
- [ ] **Task 3 (regression)**: run `bun test scripts/lib` and `bun run verify`.
  — **AC**: both exit 0; no import-cycle error from the new `pareto-order.ts` -> `pending-decisions.ts` edge (it imports `fs`, `path`, `../fs.ts`, `../state-write-guard.ts`, `./queue.ts`, `./types.ts`).

## Execution Strategy & Stop Conditions

- If importing `pending-decisions.ts` into `pareto-order.ts` creates a cycle or a test-time load failure, then stop and abort the import; export a one-line `PARK_REASON` re-home to `campaign-status/queue.ts` only if the owner agrees, otherwise add the token to `OWNER_GATE` and cite the duplicate in the PR.
- If Task 1's new cases pass before the production edit, then halt: the test does not exercise the gap (V-TEST-11).
- If any existing `pareto-order.test.ts` case changes outcome, then revert Task 2 and re-plan.

## Sprint Contract

Done when the three new tests are red then green, `bun run verify` is green, and the diff touches
only the two Touch-Paths.
