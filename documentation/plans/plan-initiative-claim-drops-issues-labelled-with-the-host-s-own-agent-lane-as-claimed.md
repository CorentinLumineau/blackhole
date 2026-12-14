---
type: plan
summary: "Initiative claim treats the campaign's own lane labels as own and keeps a milestone open when its only issue was dropped as claimed-elsewhere"
status: archived
outcome: implemented
review_trigger: "on issue-close #2353"
created: 2026-12-14
last_updated: 2026-12-14
related: [documentation/decisions/ADR-085-initiatives-in-queue-state.md]
---

# Plan - Issue #2353

## Objective
The initiative claim (`INITIATIVE_LANE = 'initiative'`) must count the campaign's own lanes (`ownLanes(readLaneConfig(config).lane)`: the configured lane, else `claude`/`blackhole`) as its own, so an issue labelled `agent:claude` or `in-progress:claude` is claimed rather than `HELD`. A milestone whose listed issues have all left only through `claimed-elsewhere` stays `pending`/`in-flight` instead of flipping to `closed`.
Pareto: gain=8 effort=3 priority=64 (>= 30).

Root cause: `claimIssue` computes `foreignLabels(snap.labels, lane)` with `lane='initiative'`, so `ownLanes('initiative') = {initiative}` and `agent:claude` is foreign and always holds (`scripts/lib/forge-adapter/claim.ts:64-74`). `applyMilestoneDrops` then closes the milestone when every listed issue is in `dropped` (`scripts/lib/wave-group.ts:118`).

Decision: extend the existing `ClaimGuard` (`scripts/lib/forge-adapter/types.ts`, production consumer `claim.ts:64`) with an optional `ownLanes` list that `foreignLabels` treats as own, rather than claiming under the host lane (which would change the label and `--release` contract, ADR-085). `claimMilestone`'s `deps.claim` gains the guard via `scripts/initiative-claim.ts`. For the milestone, `applyMilestoneDrops` closes only when every listed issue left and none left as `claimed-elsewhere` (a transient hold, unlike `closed`/`moved`); the `dropped` log is still written.

## Touch-Paths
- `scripts/lib/forge-adapter/types.ts`
- `scripts/lib/forge-adapter/claim.ts`
- `scripts/lib/forge-adapter/claim.test.ts`
- `scripts/lib/initiative-claim.ts`
- `scripts/lib/initiative-claim.test.ts`
- `scripts/initiative-claim.ts`
- `scripts/initiative-claim.test.ts`
- `scripts/lib/wave-group.ts`
- `scripts/lib/wave-group.test.ts`
- `documentation/decisions/ADR-085-initiatives-in-queue-state.md`

## Documentation Impact
ADR-085 item 8 ("sets the milestone `closed` when every listed issue has left") and § Claim timing (`HELD` drops `claimed-elsewhere`) describe the old behaviour; amend both in place via its `## Post-acceptance amendments` section. No other companion docs.

## Task Steps
1. Test first (red): in `claim.test.ts`, a snapshot with label `agent:claude` and `lane='initiative'` returns `HELD` today; with `guard.ownLanes=['claude']` it returns `CLAIMED`, and an `agent:other` label still returns `HELD`. Add an `in-progress:claude` case. Also the post-write race check (`claim.ts:95`) must ignore `ownLanes`.
   **AC**: `claimIssue(ops, n, 'initiative', u, {leaseHours, guard:{ownLanes:['claude']}})` on labels `['agent:claude']` yields `CLAIMED`; on `['agent:other']` yields `HELD` with `held_by: 'other'`.
2. Implement: add `ownLanes?: readonly string[]` to `ClaimGuard` and make `foreignLabels` skip lanes in it (both call sites, `claim.ts:64` and `:95`).
3. Wire: `ClaimDeps.claim` in `scripts/lib/initiative-claim.ts` takes the lane set; `scripts/initiative-claim.ts` passes `[...ownLanes(readLaneConfig(config).lane)]` via `{leaseHours: DEFAULT_CLAIM_LEASE_HOURS, guard:{ownLanes}}`. Reuse `ownLanes`/`readLaneConfig` (`scripts/lib/lane.ts`), no new helper.
   **AC**: in `initiative-claim.test.ts`, a fake adapter holding `agent:claude` is `claimed` in `claimMilestone` and `runInitiativeClaim` (config without `catchup.lane`), and `HELD` when the config lane is `other`.
4. Milestone: in `applyMilestoneDrops`, close only if all listed issues dropped and no drop has `reason: 'claimed-elsewhere'`.
   **AC**: `wave-group.test.ts`: one-issue milestone dropped as `claimed-elsewhere` stays `pending` with the drop logged; all-`closed` drops still give `closed`; mixed `closed` + `claimed-elsewhere` stays open. Existing close test still passes.
5. Docs: amend ADR-085 as under Documentation Impact.
   **AC**: `grep -n "claimed-elsewhere" documentation/decisions/ADR-085-initiatives-in-queue-state.md` shows the amendment stating own-lane labels are not held and that the milestone stays open.
6. Local check only: `bun test` on the four touched test files through `with-test-lock`; CI runs the rest.

Known limit (not fixed here): `claimMilestone` skips issues already in `dropped` (`initiative-claim.ts:35`), so a milestone left open by a `claimed-elsewhere` drop is not re-claimed on retry until the drop is cleared by hand; the fix removes the close and the wrong drop, not that retry gap.

## Scope Check
Fix limited to Touch-Paths; V-SCOPE-02. Public claim API change is additive and optional (V-API-01: no schema change).
