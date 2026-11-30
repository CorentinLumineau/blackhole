---
issue: 1389
type: plan
summary: "Add a 'foreign' outcome and normalised header matching to detect-doc-schema.sh so consumer INDEX schemas are kept, not overwritten or WARNed"
status: current
review_trigger: "on file change"
created: 2026-11-27
last_updated: 2026-11-27
---

# Plan - Issue #1389 - detect-doc-schema.sh 'foreign' outcome

## Objective
`scripts/detect-doc-schema.sh index` must emit `schema=foreign` when a consumer INDEX has a parseable table header that is neither mercure's nor blackhole's (extra, missing or reordered columns). The caller then keeps the consumer's columns, renders rows to them, and neither falls back to blackhole's schema nor emits a `V-INT-01` WARN. Header comparison is normalised (trim, lowercase, whitespace/hyphen runs to `_`). Pareto: Gain 6, Effort 3, Priority 48 (>= 30).

## Touch-Paths
- scripts/detect-doc-schema.sh
- scripts/detect-doc-schema.test.ts
- src/references/doc-governance.md (§ Repo Convention Precedence: three outcomes to four)
- src/agents/planner.md (Step 7 item 1: one clause)
- src/references/planner-tracks/04-design-track.md (§4.8 ready branch: one clause)
- plus all generated dist trees per `scripts/lib/build/targets.ts`
Net growth of each prose file <= 4 lines (content-gate budgets). Do not raise the implementer (11,300) or reviewer (14,000) token ceilings. Frontmatter mode is unchanged.

## Task Steps
1. Tests first (scripts/detect-doc-schema.test.ts), run red:
   - extra Traceability column on an ADR header -> `schema=foreign`
   - `Review trigger` (space) in the blackhole header -> `schema=blackhole`; kebab `review-trigger` -> `schema=blackhole`
   - missing columns / reordered columns -> `schema=foreign` (flip the existing short-header and reordered-columns tests)
   - no table, missing file, unknown mode stay `schema=ambiguous`
   - stdout-contract regex becomes `^schema=(mercure|blackhole|foreign|ambiguous)$`, with a foreign case added
   - frontmatter-mode tests unchanged
2. Script: in `detect_index` normalise each cell (trim, lowercase, `[[:space:]-]+` to `_`); mercure/blackhole equality on normalised cols; a found header that matches neither -> `emit foreign`; no header -> `ambiguous`. Update the header comment (output format, outcome list).
3. Prose: doc-governance.md § Repo Convention Precedence becomes a four-outcome contract. Add `**schema=foreign**`: keep the consumer's columns, render rows to them, no blackhole fallback, no `V-INT-01`; `ambiguous` keeps the WARN and is now only for no-table/unreadable. One clause each in planner.md Step 7 item 1 and 04-design-track.md §4.8 (`schema=foreign`: render to the consumer's columns, no WARN; `ambiguous` only keeps the WARN). Edit the src/ files only.
4. Run `bun run build` once through with-test-lock to regenerate mirrors; run only `scripts/detect-doc-schema.test.ts` and `scripts/lib/build/claude-plugin-runtime.test.ts` locally. CI runs the rest (content-gates, doc-health, agents checks).

## Acceptance Criteria
- **AC**: `bun test scripts/detect-doc-schema.test.ts` is green and was red before step 2.
- **AC**: `bash scripts/detect-doc-schema.sh index documentation/INDEX.md` still prints `schema=blackhole`.
- **AC**: doc-governance.md names four outcomes; planner.md and 04-design-track.md each grow by <= 4 lines; generated mirrors match `bun run build` (CI build-drift check green).

## Documentation Impact
doc-governance.md (SSOT for the contract, updated here), planner.md and 04-design-track.md consumers. No ADR change.

## Risks
Existing short-header consumers relying on `ambiguous` now get `foreign`; both prose consumers are updated in the same change. Issue #1390's ADR-style index handling is orthogonal and untouched.
