---
type: plan
summary: "Single-source the router rationale 500-char cap: constant, router.md citation, campaign-chains ROUTE_SCHEMA maxLength (issue #2078)"
status: archived
outcome: implemented
review_trigger: "on issue-close #2078"
created: 2026-12-08
last_updated: 2026-12-08
---

# Plan - Issue #2078

## Objective

Make the router `rationale` length cap (500 chars) a stated, single-sourced, worker-side-enforced
contract, so an over-long rationale is retried in the router worker instead of refused by
`record-route`. Priority 40 (gain 5, effort 3).

## Touch-Paths

- `scripts/lib/worker-json/constants.ts` (new exported `ROUTER_RATIONALE_MAX_LENGTH = 500`)
- `scripts/lib/worker-json/validators/router.ts` (use the constant at line 88-89)
- `src/agents/router.md` (§ Low-confidence rationale: state the cap, cite the constant by name)
- `workflows/campaign-chains.js` (`ROUTE_SCHEMA`: add `rationale` with `maxLength`)
- `workflows/campaign-chains.test.ts` (parity test), plus all generated dist trees per `scripts/lib/build/targets.ts`

## Task Steps

1. **Single constant.** Add `export const ROUTER_RATIONALE_MAX_LENGTH = 500` to `constants.ts`; replace
   the literal `500` in `validators/router.ts:88-89` (message built from the constant).
   **AC**: `grep -n "500" scripts/lib/worker-json/validators/router.ts` returns no match; the existing
   router validator test for an over-length rationale still passes with the same error text.
2. **Prompt states the cap.** In `router.md` § Low-confidence rationale, add one sentence: `rationale`
   must not exceed `ROUTER_RATIONALE_MAX_LENGTH` (`scripts/lib/worker-json/constants.ts`); over-long
   returns are refused. Do not write the number (build placeholder substitution is not needed; cite by name).
   **AC**: the sentence names `ROUTER_RATIONALE_MAX_LENGTH`; `grep -n "500" src/agents/router.md` shows no
   new occurrence of the cap. `worker-schemas.md:283` already states "≤500 chars" and stays as the field table.
3. **Workflow schema.** `ROUTE_SCHEMA` (`workflows/campaign-chains.js:30-34`) currently omits `rationale`,
   so the harness drops it from the return. Add `rationale: { type: 'string', maxLength: 500 }` (not
   `required`). The workflow file is plain JS shipped standalone and cannot import the TS constant, so
   the literal is duplicated once and pinned by test (step 4); comment names the constant as the SSOT.
   **AC**: `ROUTE_SCHEMA.properties.rationale.maxLength` equals `ROUTER_RATIONALE_MAX_LENGTH`.
4. **Parity test (red first).** In `campaign-chains.test.ts`, assert the schema's `maxLength` equals the
   imported `ROUTER_RATIONALE_MAX_LENGTH`; add/keep a validator test at length 500 (accepted) and 501
   (refused). Read how the test file reaches `ROUTE_SCHEMA` (export or source parse) before writing;
   if not exported, parse the source text rather than widening the module's public surface.
   **AC**: the test fails before step 3 (no `rationale` property) and passes after.

## Local verification

CI is the verification (`ci-first-verification`). Locally, only the one spec: `bun test workflows/campaign-chains.test.ts`
through `with-test-lock`, plus `bun run build` to regenerate mirrors before push.

## Quality note

V-DRY-01: one TS constant, one unavoidable JS literal guarded by a parity test. V-KISS-01: no new
validator layer; the schema `maxLength` is the harness's own structured-output retry mechanism.
