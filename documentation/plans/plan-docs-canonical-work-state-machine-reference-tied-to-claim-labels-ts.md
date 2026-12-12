---
issue: 2303
type: plan
status: archived
outcome: implemented
summary: "Plan for a canonical work-state-machine reference listing every state, transition owner and label, tied to code constants by a doc test"
review_trigger: "on issue-close #2303"
created: 2026-12-12
last_updated: 2026-12-12
---

# Plan - Issue #2303

## Objective

Add `src/references/work-state-machine.md`, the one canonical reference listing every work state (queue `status` and `phase`), the transition owner of each edge, and the forge label that carries each claim, plus a test that fails when a state or label defined in code is missing from the doc. In-repo only (part of #2118); no edits to other repos or home-directory skills.

Pareto: Gain 5, Effort 3, Priority = 5 x 8 = 40 (>= 30, proceed).

## Touch-Paths

- `src/references/work-state-machine.md` (new)
- `scripts/lane-claim-docs.test.ts` (new `describe` block; or a sibling `scripts/work-state-machine-docs.test.ts` if the file gets crowded)
- `src/references/blackhole-state.md` (one pointer line to the new reference, no duplicated table: V-DRY-01)
- `scripts/claim-labels.ts` only if a label constant must be exported for the test to import; otherwise untouched
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact

The new reference is the doc; `blackhole-state.md` gains the pointer. No other companion docs.

## Task Steps

1. Read the sources of truth and cite each in the doc: `QUEUE_STATUSES` / `QUEUE_PHASES` (`scripts/lib/campaign-status/queue.ts`), `DISPATCHED_STATUSES` (`scripts/lib/claim-release.ts:23`), `claimLabelsOrCampaign` / `readClaimLabels` (`scripts/lib/claim-release.ts:67,81`), `scripts/claim-labels.ts` (claim at dispatch), `scripts/release-claims.ts` (release at stop), `scripts/claim.ts` (lane claim verdicts CLAIMED / ALREADY-OWN / RECLAIMED / SKIP / HELD / CLOSED, ADR-054), and the `ai-review:*` verdict labels. Read the production call site of each structure before asserting key vs value axis in the test (data-structure orientation rule).
2. Write failing test first (TDD red): for each member of `QUEUE_STATUSES` and `QUEUE_PHASES`, and each lane-claim verdict, assert the doc names it; assert the doc names the label config keys (`claim_labels`, `issue_labels.campaign`) and the scripts that apply and release them. Derive expected values by importing the code constants, never by retyping a list in the test.
3. Write `work-state-machine.md`: one state table (state, meaning, entered by, owner/transition script, label on the forge), one transition list, one label table; link to `queue-dag.md` for schema and `orchestrator-dispatch.md` for the claim section rather than restating them.
4. Add the pointer line in `blackhole-state.md`.
5. Run `bun run build` then the verify command; confirm the doc compiles into every target.

## Acceptance Criteria (machine-verifiable)

- **AC1**: `bun test scripts/lane-claim-docs.test.ts` passes, and its new test iterates `QUEUE_STATUSES`, `QUEUE_PHASES` and the claim-verdict set imported from code, asserting `work-state-machine.md` contains each.
- **AC2**: Temporarily adding a bogus member to the imported constant (or deleting a label from the doc) makes that test fail (red-before-green evidence recorded in the PR).
- **AC3**: `grep -c 'work-state-machine.md' src/references/blackhole-state.md` returns >= 1.
- **AC4**: `bun run build` succeeds and the verify script passes; the compiled copies of the reference exist in every target listed by `scripts/lib/build/targets.ts`. Sweep scope for any "no stale list" check: `src/references/`, no exemptions.

## Threat / UI gates

`security_review_required=false` and `ui=false`: both gates inert; no stamps.

## Quality Gate Results

- touch_paths_declared: PASS
- schema_baseline: PASS (no schema change)
- ac_mapping, critical_files_exist, mitigation_concrete: not applicable on Quick Track (sections absent)
