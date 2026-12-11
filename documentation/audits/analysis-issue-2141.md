---
type: analysis
summary: "Evidence pass for issue 2141 adopted-PR queue marker: record-route/record-group CLI conventions, drainStep hold order, state-write-guard needs no change, wave-plan R5 and R6 transparent to a drain plan step, and one plan defect in the Task 3 receipt assertion"
status: current
created: 2026-12-10
last_updated: 2026-12-10
review_trigger: "on file change"
issue: 2141
confidence: 85
computed_at_revision: 1
---

# Analysis: issue #2141, adopted PR route and retroactive plan (Unit A touchpoints)

Checked against `origin/main` at `2880e69da` (the plan base; `git fetch` shows no newer commit on
the cited files). Read-only; no queue, ledger or forge writes.

## Conventions Catalog

| Pattern | Source | Usage | Plan alignment |
|---|---|---|---|
| Single-writer queue CLI: `parseFlags` + `unknownFlagKeys`, `usage()` exits 2, `fail()` exits 1, absolute `--campaign-dir`, write via `installStateFile({livePath, archiveDir, content, entityKey:'issues'})` | `scripts/record-route.ts:15-33,46-70`, `scripts/record-group.ts:15-33` | 2 queue writers (`record-route`, `record-group`) plus `campaign-record.ts` | Matches the plan. |
| Pure planner in `scripts/lib/record-*.ts` returning `{ok:false,reason}` or a result, CLI does I/O only | `scripts/lib/record-route.ts:27` (`planRecordRoute`), `scripts/lib/record-group.ts` | 2 | Matches `planAdopt/planAdvance/planAttempt`. |
| Idempotent no-op: identical input writes nothing, exit 0 | `record-route.ts:49` (`recorded:false`), `isDeepStrictEqual` in `lib/record-route.ts` | 2 | Plan's "already recorded" fits. |
| CLI test shape: tmp campaign dir via `makeTempDir`, spawn script, assert exit code and byte-identical queue | `scripts/record-route.test.ts:1-25` | 1 (+ `record-group.test.ts`) | Reuse for `scripts/record-adoption.test.ts`. |
| Guarded write: `installStateFile` snapshots to `archive/`, validates `.tmp`, installs | `scripts/lib/state-write-guard.ts:284-309` | all state writers | Reuse as planned. |
| Manifest reads: `dispatchGaps`, `checkRouteArtifacts`, `validateEntries`, `loadManifest` | `scripts/lib/route-artifacts.ts:48,54`, `scripts/lib/carry-staged-artifacts.ts` | route-artifacts CLI | Reuse for `advance` (V-INT-02). |
| JSON file read with label: `readJsonFile(path,label)` | `scripts/lib/fs.ts:53` | many | Reuse for `--pr-file`, `--manifest`. |
| Receipt role binding: `receiptBindsRole` (`wave-receipt.ts:~96`), `stepRoles` (`:83`), `STEP_ROLES[plan]=['planner']` (`:20`) | `scripts/lib/wave-receipt.ts` | state guard + validator | Plan's "no table edit" claim holds. |
| Hold regexes `FOREIGN_HOLD/OWNER_GATE/TRUNK_GATE` | `scripts/lib/pareto-order.ts:24-27` | `drainStep`, `readyHold` | Reuse; see Contradictions C2. |

`argv-flags.ts` V-ARGV-01 guards a closed 15-path allowlist; `record-adoption.ts` is not on it, so the
guard neither requires nor forbids the import. Using it is still the right convention.

## Architecture Coherence

- **Single marker (V-INT-04)**: no existing field records adoption. `grep adopted scripts/lib/forge-sync.ts
  campaign-status/types.ts state-write-guard.ts` finds nothing, so one new optional field on `QueueIssue`
  (`types.ts`, group fields at `:68-72` are the precedent for optional state added without a type
  migration) does not create a variant of a solved concern.
- **state-write-guard needs no change.** `validateStateWrite` binds queue `status`/`phase` enums, the
  `group_*` coherence rules and the V-WAVE-02 `dispatch`/in-flight/phase transition rule. It does not
  whitelist per-issue keys, so an `adopted` object passes. `adopt`/`advance`/`attempt` change none of
  `status`, `phase`, `dispatch`, so V-WAVE-02 does not bind them. Confirmed against the plan's claim.
- **`drainStep` today** (`pareto-order.ts:47-70`): returns null for done or no-PR-no-dispatch entries; then
  `dispatch` -> held running; `FOREIGN_HOLD` -> held foreign (this is what strands a lane-noted adopted
  entry); `OWNER_GATE` -> owner; `TRUNK_GATE` -> trunk-fix; `DELIVERED` -> owner-merge; non-open
  `pr_facts` -> pr-state-unknown; no verdict -> `review`; non-LGTM verdict -> `fix-round` (heavy,
  `STEP_ROLES['fix-round']=['implementer']`); then ci-fix, rebase, promote-artifact (only on the
  `artifact-unpromoted` note), fix-metadata, merge-gate. Inserting the adoption branch after the
  `dispatch` line and before `FOREIGN_HOLD` is the only position that avoids the foreign-hold trap, as
  the plan states.
- **Adding `'plan'` to `DrainWorkerStep` is closed-world safe**: `STEP_WEIGHT` and `STEP_ROLES` are
  `Record<ChainStep | DrainWorkerStep, ...>` and `plan` is already a `ChainStep` key in both, so neither
  table and `wave-shape.test.ts`'s full-object `STEP_WEIGHT` assertion change. `wave-plan.ts`
  `planWave` builds a drain unit with `chain:[step.step]` (`pareto-order.ts:~228`), and R5
  (`wave-plan.ts:84-88`) compares the unit chain to `want.chain`, which is the same value, so a drain
  `plan` unit passes R1/R5. R6 `checkUnitSize` fires only for `step === 'implement'`
  (`unit-size.ts:55`), so it never binds this unit.
- **Other `drainStep` consumers are generic**: `roadmap/render.ts:51`, `campaign-status/roadmap-row.ts:43`,
  `heldOf`, `isCandidate`, `checkBatch` branch on `kind`, not on a step name. Transparent.
- **forge-sync interaction**: `applyLane` (`forge-sync.ts:203-207`) rewrites a note only when the entry is
  `ready` or already `blocked` with a lane note. `adopt` clears the lane note and leaves `status:
  blocked`, so on a `blocked` entry a later sync leaves it alone. A `ready` adopted entry, or a repeat
  foreign label, would re-apply `another lane:`; the adoption branch sits ahead of `FOREIGN_HOLD`, so the
  step survives. That durability is #2142's scope; it only reads `adopted`. A closed-unmerged PR nulls
  `pr` and drops `pr_facts` (`forge-sync.ts:313-316`), so the marker goes inert via `adopted.pr !== pr`.
- Gate state now: `route-artifacts.ts --issue 2141 --phase dispatch` exits 1 with `route "analyze" has no
  staged manifest entry` (cleared by staging this note).

## Performance Baselines

None measurable for this surface (pure in-memory functions over a queue object, no hot path). Omitted
deliberately; the plan records its own test baseline (204 pass, 0 fail, 8 files).

## Contradictions with the plan

- **C1 (plan defect, Task 3)**: Task 3 asserts the receipt binds the planner "through `stepRoles`" using
  `receiptBindsRole(receipt, keys, role)` (`wave-receipt.ts:91`) and expects `implementer` to give false.
  `receiptBindsRole` returns true for `planner`, `implementer` and `reviewer` unconditionally
  (`ALWAYS_BOUND_ROLES`, `:88-93`); it never reads the unit's step, so the `implementer` -> false
  assertion would fail. The step-aware function is `receiptHolds(receipt, key, role?, step?)`
  (`wave-receipt.ts:73`): `receiptHolds(r, keys, 'planner', 'plan')` is true and
  `receiptHolds(r, keys, 'implementer', 'plan')` is false (`stepRoles('plan')` = `['planner']`). Use it,
  with `unitKeys` for the key. Minor line drift: `STEP_ROLES` is at `:15`, `stepRoles` at `:83`, as cited.
- **C2 (design gap)**: plan step 2 matches `OWNER_GATE`, whose `awaiting-plan` alternative is an
  unanchored substring and also matches `awaiting-plan-approval`, which is intended; but it also means an
  entry whose note was not cleared by `adopt` (a note kept because it is not `another lane:`, `open PR:`
  or bare `awaiting-plan`, e.g. `awaiting-plan (#2141): ...` is cleared by `(?!-)`, fine) stays
  `owner`-held. Behaviour is consistent with the plan; flagged so the implementer tests
  `awaiting-plan (#2141): ...` explicitly (it is #2083's real note).
- **C3 (minor)**: the adoption branch skips the `DELIVERED` check, so an adopted entry at `stage: plan`
  carrying `delivered-at-LGTM` is routed to `plan` rather than held `owner-merge`. Unlikely (adoption
  precedes review) but the plan lists no case; add one or document that `adopt` refuses it.
- No contradiction on `state-write-guard.ts`, `route-artifacts.ts`, `wave-plan.ts` (no edit needed), or
  the 10-file Touch-Paths / R6 file budget (`pr-sizing.ts` `max_files` 12).
