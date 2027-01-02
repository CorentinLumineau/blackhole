---
type: plan
summary: "Share GitHub App token 403 fallback across release, claim, and initiative-claim (#3930)"
status: archived
outcome: implemented
review_trigger: "on issue-close #3930"
created: 2026-12-29
last_updated: 2026-12-29
issue: "#3930"
track: quick
supersedes_adr: null
related: []
adopted_pr: null
---

# Plan - Issue #3930

## Objective
Allow `scripts/claim.ts` and `scripts/initiative-claim.ts` to claim issues without `--user` when authenticated with a GitHub App installation token (`GET /user` returns HTTP 403 `Resource not accessible by integration`), sharing one fallback helper with `GitHubForgeAdapter.release` and skipping assignment while still writing the lane label and claim ref. Any other `GET /user` failure continues to propagate and stop the claim.

## Touch-Paths
- `scripts/lib/forge-adapter/claim.ts`
- `scripts/lib/forge-adapter/claim.test.ts`
- `scripts/lib/forge-adapter/github.ts`
- `scripts/lib/forge-adapter/github.test.ts`
- `scripts/lib/forge-adapter/types.ts`
- `scripts/claim.ts`
- `scripts/claim.test.ts`
- `scripts/initiative-claim.ts`
- `scripts/initiative-claim.test.ts`
- `documentation/plans/plan-fix-claim-github-app-token-403-fallback.md`
- `documentation/INDEX.md`

Generated script copies under `.cursor/scripts/`, `plugins/blackhole/scripts/`, and `plugins/blackhole-claude/scripts/` follow from `bun run build`.

## Documentation Impact
- Added this carried plan under `documentation/plans/`.
- Regenerated `documentation/INDEX.md` via `bun run scripts/generate-doc-index.ts --write`.
- No ADR or user-facing reference docs require updates: `release` already documents the lane-label-is-the-claim behavior and `claim` now matches it through `claimUser`.

## Verification
- TDD Red: `bun test scripts/claim.test.ts scripts/initiative-claim.test.ts scripts/lib/forge-adapter/github.test.ts scripts/lib/forge-adapter/claim.test.ts` failed with 4 expected failures before production edits.
- TDD Green: `bun test scripts/claim.test.ts scripts/initiative-claim.test.ts scripts/lib/forge-adapter/github.test.ts scripts/lib/forge-adapter/claim.test.ts` passed (317 pass, 0 fail).
- Typecheck: `bun run typecheck` exited 0.
- Build: `bun run build` exited 0 and synced `.cursor/scripts/`, `plugins/blackhole/scripts/`, and `plugins/blackhole-claude/scripts/`.
- Doc index: `bun run scripts/generate-doc-index.ts --check` exited 0.
