---
type: plan
summary: "Enforce owner holds on pr: null folded issues in holdGate by reusing issueWaitsOnOwner, withAnsweredHolds, and answeredHolds"
status: archived
outcome: implemented
review_trigger: "on issue-close #4020"
created: 2026-12-29
last_updated: 2026-12-29
issue: "#4020"
track: quick
supersedes_adr: null
related: []
adopted_pr: null
---

# Plan: Enforce owner holds on `pr: null` folded issues in `holdGate`

## Objective

Fix `holdGate` in `scripts/lib/land/gates-local.ts` so folded issues with `pr: null` (or `undefined`) enforce the same owner-hold rules as PR-linked issues:

- `awaiting-user:` / `needs-chef:` / other owner-gate notes
- Standing owner `Hold` decisions in `decisions` (including when a foreign-lane note is also present; released decisions do not hold)
- Paused initiatives (via `withAnsweredHolds`)
- `status: 'blocked'` with an owner `waitReason` (while non-owner `blocked` states and stale unblocked notes remain non-holding)

Extract and export `issueWaitsOnOwner` in `scripts/lib/pr-drain.ts` from the existing `waitsOnOwner` predicate inside `prHolds`, substituting a synthetic PR number when `issue.pr` is absent so `drainStep` evaluates note/review/kind owner holds identically without duplicating logic.

## Touch-Paths

- `scripts/lib/pr-drain.ts`
- `scripts/lib/land/gates-local.ts`
- `scripts/lib/land/gates-local.test.ts`
- `.cursor/scripts/lib/pr-drain.ts` (synced by `bun run build`)
- `plugins/blackhole/scripts/lib/pr-drain.ts` (synced by `bun run build`)
- `plugins/blackhole-claude/scripts/lib/pr-drain.ts` (synced by `bun run build`)
- `documentation/plans/plan-kaizen-holdgate-folded-issue-owner-holds.md`
- `documentation/INDEX.md`

## Documentation Impact

- Add this carried plan document and update `documentation/INDEX.md` via `bun run scripts/generate-doc-index.ts --write`.
- No user-facing reference or ADR prose needs updating: this brings `holdGate` into conformance with existing `queue-dag.md` folded-issue hold rules.

## Verification

- TDD red step: add DRY regression tests in `scripts/lib/land/gates-local.test.ts` and confirm the 8 new `pr: null` owner-hold cases fail before production edits (125 pass, 8 fail).
- Narrow tests: `bun test scripts/lib/land/ scripts/lib/pr-drain.test.ts` (all pass).
- Typecheck: `bun run typecheck` (exit 0).
- Build sync: `bun run build` (exit 0).
- Doc index: `bun run scripts/generate-doc-index.ts --write && bun run scripts/generate-doc-index.ts --check` (exit 0).
