---
type: plan
summary: "An optional config key sets how long a session's claim marker holds an issue; 3 h 30 stays the default"
status: archived
outcome: implemented
review_trigger: "on issue-close #3922"
created: 2026-12-28
last_updated: 2026-12-28
issue: "#3922"
track: quick
related: [documentation/plans/plan-fix-claim-initiative-claim-ts-claims-and-releases-over-another-session-s-live-cl.md]
---

# Plan - Issue #3922

## Objective
A host repository's per-session claim marker holds an issue for the lease the host applies, read from the optional config key `claim_marker_lease_hours`, on claim and on release. Without the key it holds for 3 h 30, as today.

## Record
This plan was written after a first implementation: PR #3965, branch `claude/issue-3922`, head `9c743aa9f33b5c9fd6f1b6bb492cb062995d9657`. Task 2 asks for a change that head does not contain.

## Root cause
`scripts/lib/claim-marker.ts` compares a marker's age with the constant `MARKER_LIVE_MS`. The host posts and expires the markers and may use a longer lease, which nothing lets the campaign config say (#3744, #3745).

## Touch-Paths
- `scripts/lib/claim-marker.ts`
- `scripts/initiative-claim.ts`
- `scripts/initiative-claim.test.ts`
- `scripts/lib/claim-cli.ts`
- `src/references/config-template.md`

Plus all generated dist trees per `scripts/lib/build/targets.ts`.

Not touched: `scripts/claim.ts`, unless PR #3963 is on the target branch before this change merges (task 4).

## Documentation Impact
`src/references/config-template.md`: one row in the key table and one row in the status-page coverage table. The key is optional, so the first-bootstrap config does not carry it.

## Task Steps
1. Tests first, in `scripts/initiative-claim.test.ts`, through `runInitiativeClaim`.
   **AC**: with a marker of another session that is 4 h old, claim and release go ahead when the key is absent, and the marker holds the issue on both when the key is `6`. With `0`, `-1`, `"6"` or `null` the command throws a message naming `claim_marker_lease_hours` and makes no forge call. The new cases fail before the change.
2. Add `readMarkerLeaseMs(config)` to `scripts/lib/claim-marker.ts` beside `readMarkerAuthors`, validating with `isPositive` from `scripts/lib/usage-budget.ts`. `otherMarkerHolder` takes the lease as a required parameter, with no default, so a caller cannot silently ignore the config. `MARKER_LIVE_MS` stays as the reader's default.
   **AC**: `otherMarkerHolder` declares the lease parameter without a default value; `bun run typecheck` exits 0; `bun test scripts/initiative-claim.test.ts` exits 0.
3. Read the lease once in `scripts/initiative-claim.ts`, before any label or ref write, and pass it to `otherMarkerHolder`; declare the key in `ClaimConfig` (`scripts/lib/claim-cli.ts`).
   **AC**: the cases of task 1 pass.
4. Cover every caller. On `bb32b3f4` the only production caller is `scripts/initiative-claim.ts:84`. PR #3963 (open) adds a second one in `scripts/claim.ts`. If it merges first, this change passes `readMarkerLeaseMs(config)` there, adds `scripts/claim.ts` and `scripts/claim.test.ts` to Touch-Paths and tests the 4 h marker on `--claim` and `--release`. If this change merges first, #3963 must do the same: say so on #3963.
   **AC**: `grep -rn "otherMarkerHolder(" scripts --include='*.ts'` shows the lease argument on every call, on the branch rebased onto the target branch.
5. Document the key in `src/references/config-template.md` (unit hours, default `3.5`, fractions allowed, any other value refused), then `bun run build` and commit the generated trees.
   **AC**: `bun run verify` exits 0 and `git status --porcelain` is empty after it.
