---
type: plan
summary: "fix(design-aggregate): malformed refactoring_impact rows crash the CLI or pass as ready"
status: archived
outcome: implemented
review_trigger: "on issue-close #4053"
created: 2026-12-29
last_updated: 2026-12-29
issue: "#4053"
track: quick
supersedes_adr: null
related: []
adopted_pr: null
---

# Plan #4053 — Reject Malformed `refactoring_impact` Rows in `design-aggregate`

## Problem & Objective

`validateInput` in `scripts/design-aggregate.ts` previously checked only `Array.isArray(input.primary.refactoring_impact)` without validating row elements, while `aggregateDesign` directly evaluated `row.classification === 'BREAKING'`. Consequently:

- A `null` row threw an unhandled `TypeError` (CLI exit `1`, no JSON output).
- Non-object primitives (`"x"`), arrays, or rows with missing, non-string, unknown, or wrong-cased `classification` (such as `{"classification": "breaking"}`) evaluated to `false` and silently passed with `status: "ready"`.

Validate every `primary.refactoring_impact` row in `validateInput` so malformed rows return exit `0` with fail-safe JSON `{ status: 'blocked', winner: null, reasons: ['malformed-input'], scorer_results: [], detail }`, while preserving existing behavior for valid `BREAKING`, `DEPRECATION`, and `TRANSPARENT` rows.

## Scope

- Define the module-internal `REFACTORING_IMPACT_CLASSIFICATIONS` tuple (`['BREAKING', 'DEPRECATION', 'TRANSPARENT']`) and `isRefactoringImpactRow` helper in `scripts/design-aggregate.ts`.
- Validate each element of `primary.refactoring_impact` inside `validateInput` (plain object, valid `classification`, optional `consumer` and `note` strings when present) with a diagnostic naming `primary.refactoring_impact[<i>]`.
- Add unit and CLI regression tests in `scripts/design-aggregate.test.ts` covering non-object rows, invalid/missing/wrong-cased classifications, non-string optional fields, and valid rows (including minimal `{ "classification": "BREAKING" }`).
- Rebuild mirrored plugin copies with `bun run build`.
- Stage and carry this plan into `documentation/plans/` and update `documentation/INDEX.md`.

## Touch-Paths

- `scripts/design-aggregate.ts`
- `scripts/design-aggregate.test.ts`
- `.cursor/scripts/design-aggregate.ts` (build-synced copy via `bun run build`)
- `plugins/blackhole/scripts/design-aggregate.ts` (build-synced copy via `bun run build`)
- `plugins/blackhole-claude/scripts/design-aggregate.ts` (build-synced copy via `bun run build`)
- `documentation/plans/plan-fix-design-aggregate-malformed-refactoring-impact-rows-crash-the-cli-or-pass-as.md`
- `documentation/INDEX.md`

## Acceptance Criteria

- A row that is not a plain object (`null`, primitive, array) returns exit `0` and `status: "blocked"` with `reasons: ["malformed-input"]`.
- A row whose `classification` is missing, non-string, wrong-cased, or not one of `BREAKING`, `DEPRECATION`, `TRANSPARENT` returns exit `0` and `status: "blocked"` with `reasons: ["malformed-input"]`, never `ready`.
- Valid rows (`BREAKING`, `DEPRECATION`, `TRANSPARENT`, including minimal `{ "classification": "BREAKING" }`) produce the same verdict as before.
- Unit and CLI tests cover each case and fail on `main` prior to the fix.

## Documentation Impact

`docs_governance.enabled` is `true`; no public CLI flags, schemas, or ADRs change. Only this carried plan and its row in `documentation/INDEX.md` are added.

## Verification

- `bun test scripts/design-aggregate.test.ts`
- `bun run build`
- `bun run scripts/generate-doc-index.ts --check`
- `bun run scripts/route-artifacts.ts --campaign-dir /Users/morphism/git/blackhole/.blackhole --issue 4053 --phase pr --diff-file <path>`
- `bun run scripts/staged-promotion-sweep.ts --campaign-dir /Users/morphism/git/blackhole/.blackhole --repo-root "$(pwd)" --ref HEAD --issue 4053 --check`
