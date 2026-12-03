---
type: plan
summary: "Prefix validateFinding required-field errors with the finding path"
status: archived
outcome: implemented
review_trigger: "on issue-close #1848"
created: 2026-12-03
last_updated: 2026-12-03
---

# Plan - Issue #1848

## Objective
`validateFinding` (`scripts/lib/worker-json/shared-validators.ts`) must name the finding's path on its required-field errors: `findings[0].vcode: expected string`, not `vcode: expected string`. Root cause: `requireField` (`scripts/lib/worker-json/predicates.ts:54`) emits bare `<field>: ...` messages and `validateFinding` pushes them into `errors` unprefixed, whereas its enum/optional-field errors and `validateFindingLocation` already carry `path`. Pareto: Gain 4, Effort 2, Priority 36 (>= 30).

## Touch-Paths
- `scripts/lib/worker-json/shared-validators.ts`
- `scripts/validate-worker-json.test.ts`

No build source under `src/**`, so no generated dist trees change.

## Task Steps
1. (Test first) In `scripts/validate-worker-json.test.ts`, in the existing `describe('reviewer finding convergence fields')` block, add a test: a finding with wrong types for `vcode`, `severity`, `file`, `line`, `summary` yields `findings[0].<field>: expected string|number` for each; a payload `findings: [{}, { vcode: 'V-DRY-01' }]` yields `findings[0].vcode: required` and `findings[1].summary: required`; no error matches `^(vcode|severity|file|line|summary):`. Confirm red.
2. In `validateFinding`, collect the `requireField` calls (`vcode`, `severity`, `file`, `line`, `summary`, and the V-PARETO-02 `gain`/`effort` ones) into a local `fieldErrors` array and `errors.push(...fieldErrors.map((e) => `${path}.${e}`))`, the same `.map` prefix pattern `validateFindingLocation` already uses (same file). Leave `pushEnumError` calls untouched (already prefixed; never double-prefix `severity`).
3. Scout Check inside the diff only.

## Codebase Conventions
- Prefix pattern to reuse: `validateFindingLocation` in the same file (`errors.map((error) => `${path}.${error}`)`); do not change `requireField`'s signature (other validators call it with bare messages, V-INT-02/V-SCOPE-01).
- Existing assertions: `validate-worker-json.test.ts:709` matches `findings[0].severity` via `.includes`, unaffected; `enum-source.test.ts` asserts on the implementer `companion_repairs` enum message, a different validator.
- Tests use `validateWorker('reviewer', payload)` with the `reviewer(...)` helper in the finding-convergence describe block.

## Acceptance Criteria
- **AC1**: for each of `vcode`, `severity`, `file`, `line`, `summary`, a wrong-typed or missing value in `findings[i]` produces an error string starting with `findings[i].<field>:`; verified by the new test in `scripts/validate-worker-json.test.ts` (CI `bun test`).
- **AC2**: no error returned by `validateWorker('reviewer', ...)` for these five fields lacks the `findings[i].` prefix (same test, regex negative assertion).
- **AC3**: all pre-existing tests in `scripts/validate-worker-json.test.ts` still pass in CI.

## Documentation Impact
None: internal validator message format; no public API or doc under `documentation/` describes these strings.

## Scope Amendments

- **Widen**: `scripts/lib/worker-json/finding-vcode.test.ts` is added to Touch-Paths. One existing assertion there expects the old unprefixed blank-vcode error text and must follow the new `findings[i].` prefix (expectation updated to the prefixed form, not weakened).
