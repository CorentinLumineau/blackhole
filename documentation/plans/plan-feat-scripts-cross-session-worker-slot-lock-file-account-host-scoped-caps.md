---
type: plan
summary: "Implementation plan for the cross-session worker-slot lock file with account and host scoped caps (worker-slots CLI, --slot-cap on usage-budget and resource-gate)"
status: archived
outcome: implemented
review_trigger: "on issue-close #1762"
created: 2026-12-03
last_updated: 2026-12-03
---
# Plan: cross-session worker-slot lock file (account + host scoped caps)

## Objective
Two campaign sessions on one Claude account and one workstation share a 5-hour quota and the host RAM, but could not see each other's in-flight workers. Add a cross-session worker-slot pool: `scripts/worker-slots.ts acquire|release|status` over one leased lock file keyed by account and host, stored outside any repo, and a `--slot-cap <n>` flag on `usage-budget.ts` and `resource-gate.ts` so a spawn round never plans past the free slots. Part of #1757 (slice 5).

## Touch-Paths
- scripts/lib/worker-slots.ts
- scripts/lib/worker-slots.test.ts
- scripts/worker-slots.ts
- scripts/worker-slots.test.ts
- scripts/usage-budget.ts
- scripts/usage-budget.test.ts
- scripts/resource-gate.ts
- scripts/lib/resource-gate.test.ts
- src/references/orchestrator-runtime.md
- documentation/reviews/review-feat-scripts-cross-session-worker-slot-lock-file-account-host-scoped-caps.md
- documentation/INDEX.md (regenerated)
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Task Steps
1. Lib `scripts/lib/worker-slots.ts`: `Slot` {session, repo, issue, since, lease_until}; `acquireSlot` (refuse at cap, renew own slot keeping `since`, drop lapsed slots), `releaseSlots`, `slotStatus`, `capWorkersBySlots`, `readSlotPressure`. One JSON file `<account>@<host>.json` under `BLACKHOLE_SLOTS_DIR`, else the XDG state dir; mutations under a mkdir mutex broken when stale; default lease 40 minutes (matches the peer-campaign heartbeat).
2. CLI `scripts/worker-slots.ts acquire|release|status --json` using `parseFlags` from `scripts/lib/argv-flags.ts`; exit 0 ok, 1 refused (cap held), 2 usage.
3. `--slot-cap <n>` [`--slots-dir <path>`] on `usage-budget.ts` and `resource-gate.ts`: lower planned workers to the free slots, append a reason to `reasons`, fail open (bad or absent flag warns and changes nothing).
4. Playbook paragraph in `src/references/orchestrator-runtime.md`: acquire per worker, renew by repeating `acquire`, release at merge or blocker, pass `--slot-cap` to the two gates.

## Acceptance Criteria
- **AC**: lib tests cover two sessions acquiring past the cap (second refused), lease expiry freeing a slot, and a crashed holder's slot reclaimed after the lease.
- **AC**: `worker-slots.ts acquire` past the cap exits 1; `release` frees the slot; `status --json` lists live and expired slots.
- **AC**: `usage-budget.ts --slot-cap N` lowers `workers` to the free slots (zero when all held) and records the reason; a malformed `--slot-cap` warns and leaves `workers` unchanged.
- **AC**: `resource-gate.ts --slot-cap N` caps its batch size the same way, fail-open.
- **AC**: no new config key is introduced; the cap is a flag supplied by the owner pacing decision.

## Documentation Impact
`src/references/orchestrator-runtime.md` (spawn-round paragraph); generated dist copies rebuilt. A review artifact is carried at the target above.

## Codebase Conventions
- Mirror `--ci-capacity` (`scripts/lib/ci-capacity.ts:69` `capWorkersByCi`): fail-open flags, reason appended to `reasons`, can only lower `workers`.
- Flag parsing through `parseFlags`/`unknownFlagKeys` (`scripts/lib/argv-flags.ts`, `V-ARGV-01`).
- No repo-local state: the pool lives outside any repo so every clone and worktree of every session sees one file.
- Lease default reuses the 40-minute peer-campaign heartbeat figure (`scripts/peer-campaigns.ts`).
