---
type: plan
summary: "Catch owner holds in initiative claim and perpetual initiative replan (#3936)"
status: archived
outcome: implemented
review_trigger: "on issue-close #3936"
created: 2026-12-29
last_updated: 2026-12-29
issue: "#3936"
track: quick
supersedes_adr: null
related: ["#3926"]
---

# Plan - Issue #3936

## Objective
Align owner-hold detection across `initiative-claim` and `forge-sync` so answered `Hold` decisions behind foreign notes, `blocked` entries holding the configured or default owner-gate label, and perpetual initiative `replan` under an answered `Hold` are all judged consistently.

## Touch-Paths
- `scripts/lib/pareto-order.ts`
- `scripts/lib/pareto-order.test.ts`
- `scripts/lib/initiative-claim.ts`
- `scripts/lib/initiative-claim.test.ts`
- `scripts/initiative-claim.ts`
- `scripts/initiative-claim.test.ts`
- `scripts/lib/lifecycle-repair.ts`
- `scripts/lib/lifecycle-repair.test.ts`
- `scripts/forge-sync.ts`
- `scripts/forge-sync.test.ts`
- `documentation/decisions/ADR-085-initiatives-in-queue-state.md`
- `documentation/plans/plan-fix-owner-hold-initiative-claim-perpetual-replan.md`
- `documentation/INDEX.md`

Generated script copies under `.cursor/scripts/`, `plugins/blackhole/scripts/`, and `plugins/blackhole-claude/scripts/` follow from `bun run build`.

## Documentation Impact
- Updated `documentation/decisions/ADR-085-initiatives-in-queue-state.md` (§ Claim timing) to reference `hasOwnerHold` and `ownerGateLabelOf` for `blocked` entries.
- Regenerated `documentation/INDEX.md` via `bun run scripts/generate-doc-index.ts --write`.

## Critical Files
- `scripts/lib/pareto-order.ts`
- `scripts/lib/initiative-claim.ts`
- `scripts/initiative-claim.ts`
- `scripts/lib/lifecycle-repair.ts`
- `scripts/forge-sync.ts`

## Codebase Conventions
- Reuse `waitReason` (`scripts/lib/campaign-status/blocked-classes.ts`), `ownerGateLabelOf` / `ownerHoldLabelsOf` (`scripts/lib/owner-gate.ts`), and `withAnsweredHolds` (`scripts/lib/owner-hold.ts`).
- Never persist synthetic answered-hold notes into `queue.json`.

## Design Decisions
- **Dedicated `hasOwnerHold` predicate instead of reordering `readyHold`**: `wave-plan` needs `readyHold` to continue reporting foreign-lane holds first, while `claimMilestone` needs a boolean owner-hold check that is not masked by `another lane:`, `another session:`, or `open PR:` notes.
- **Pass `ownerGateLabelOf(config)` for `blocked` entries only**: preserves the existing behavior where unblocked (`ready`) entries carrying the default `needs-owner` park label remain claimable unless `decisions.owner_gate` is configured.
- **Pass overlaid `judged` issues to `settleInitiatives` for `replan` only**: keeps `isAbandoned` inspecting raw entries while suppressing perpetual `replan` when the only free issue is under an answered `Hold`.

## Acceptance Criteria
- [x] AC1: An entry whose owner decision is a `Hold` in force is listed under `held` whatever other note it carries (`another lane:`, `another session:`, `open PR:`) — tests: `scripts/initiative-claim.test.ts`, `scripts/lib/initiative-claim.test.ts`, `scripts/lib/pareto-order.test.ts`.
- [x] AC2: A `blocked` entry with the configured or default owner-gate label is listed under `held`; an unblocked entry with the default label is not affected — tests: `scripts/initiative-claim.test.ts`, `scripts/lib/initiative-claim.test.ts`.
- [x] AC3: `replan` stays empty when the only free issue of a perpetual initiative is under an answered `Hold` — tests: `scripts/forge-sync.test.ts`, `scripts/lib/lifecycle-repair.test.ts`.
- [x] AC4: One test for each case, red before the fix.

## Task Breakdown
- [x] **T1 Add `hasOwnerHold` and wire into `claimMilestone`** — detect owner holds behind foreign notes and check `ownerGateLabel` for `blocked` entries. — **AC**: AC1, AC2, AC4.
- [x] **T2 Wire `withAnsweredHolds` into `settleInitiatives` replan** — pass overlaid `judged` view for `replan` while keeping raw entries for `isAbandoned`. — **AC**: AC3, AC4.
- [x] **T3 Sync ADR-085, dist copies, and doc index** — update Claim timing rule, regenerate built scripts and `documentation/INDEX.md`. — **AC**: AC1, AC2, AC3.

## Quality Gate Results
| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | PASS (no schema change) |
| `ac_mapping` | PASS |
| `critical_files_exist` | PASS |
| `mitigation_concrete` | PASS |

## Sprint Contract
Done when rebased cleanly onto `origin/main`, narrow tests + typecheck + build + doc index check pass locally, and CI is green on the pushed head.
