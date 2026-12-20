---
type: plan
summary: "Plan for issue 2619: correct the freshness-gate wording for the exempt decision files and guard forge-sync parkLanded on a stale tracked clone, pinned by a landed-entry test"
status: archived
outcome: implemented
review_trigger: "on issue-close #2619"
created: 2026-12-20
last_updated: 2026-12-20
related: []
---

# Plan: stale-clone freshness wording and parkLanded guard (issue 2619)

## Objective
Fix two WARN findings from the #2610 review: (1) the `state-write-guard.ts` docblock and `blackhole-state.md` write-protocol step 0 wrongly say decide-round's publish step is the freshness gate for the exempt `owner-decisions.json` and `pending-decisions.json`; only the `decide_publish: "direct"` opt-in gates freshness. (2) forge-sync's `parkLanded` wrote and archived `pending-decisions.json` on a stale tracked clone before the guarded queue install refused; guard it. Documents the work as implemented in PR #2623.

## Touch-Paths
- `scripts/lib/state-write-guard.ts`
- `scripts/forge-sync.ts`
- `scripts/forge-sync.test.ts`
- `src/references/blackhole-state.md`

plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
`src/references/blackhole-state.md` write protocol step 0 (in Touch-Paths); no other doc affected.

## Threat note
`route.security_review_required` is true. The change narrows writes: `parkLanded` now refuses on a stale tracked clone via the exported `staleTrackedStateReason`, so no auth, user-data or endpoint surface is added.

## Task Steps
1. Red-first test in `forge-sync.test.ts`: a landed entry on a clone behind origin rejects with `Refusing to write tracked .blackhole state` and leaves no `pending-decisions.json` or `archive/`. **AC**: that test passes under `bun test scripts/forge-sync.test.ts`.
2. Export `staleTrackedStateReason` from `state-write-guard.ts` and call it at the top of `parkLanded` (new `queuePath` parameter), throwing `Refused to write <queue>: <reason>` when stale. **AC**: `parkLanded` writes nothing when stale.
3. Correct the `LOCAL_FIRST_STATE_FILES` docblock and `blackhole-state.md` step 0 wording. **AC**: both state that only the `decide_publish: "direct"` opt-in gates freshness and that forge-sync parks after the same check.
