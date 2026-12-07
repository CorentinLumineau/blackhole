---
issue: 2029
type: plan
status: archived
outcome: implemented
summary: "Make campaign-chains dispatch return the reviewer's and implementer's whole returns so review-aggregate accepts the review"
review_trigger: "on issue-close #2029"
created: 2026-12-07
last_updated: 2026-12-07
rulings_checked_at: 8
related: [documentation/plans/plan-campaign-chains-decide-planner-dispatch-check.md]
---

# Plan - Issue #2029

## Objective
Make `workflows/campaign-chains.js` `dispatch` return the reviewer's and implementer's whole return
objects, so the `review` field is a file `scripts/review-aggregate.ts --reviewer-file` accepts as is
and the orchestrator can cross-check the implementer's `decision_records` (V-FIX-01).

Root cause (not the symptom): `REVIEW_SCHEMA` and `IMPL_SCHEMA` are the structured-output contracts the
harness enforces on the agent return, and they declare only `{verdict, findings}` and
`{status, pr_number}`. Undeclared fields (`status`, `recheck`, `verification`, `verification_legs`,
`loaded_modules`, `criteria`, `decision_records`, `evidence`, ...) are dropped, and `verdict` is not a
reviewer field at all (`reviewer-schemas.md` § Reviewer: `status` + `findings`). Harder alternative
considered: have the orchestrator re-spawn a reviewer directly for every dispatch review (today's
workaround). Rejected: it discards the workflow's reviewer leg entirely. Alternative 2: drop the
schemas. Rejected: the schema is what makes the harness return structured JSON at all.

Pareto: Gain 5, Effort 2, Priority 45 (>= 30).

## Touch-Paths
- `workflows/campaign-chains.js`
- `workflows/campaign-chains.test.ts`
- `scripts/review-aggregate.ts` (add `export` to `isReviewerInput`, nothing else; the test needs the validator the CLI uses, not a copy: V-INT-02)
- `src/references/claude-code-native.md` plus all generated dist trees per `scripts/lib/build/targets.ts` (this includes the shipped copies of `workflows/campaign-chains.js`)

## Documentation Impact
- `src/references/claude-code-native.md` § Claude Code (lines ~137-139): says `review` is `{verdict, findings[]}`; becomes the full reviewer return, and states the `implement` outcome also carries the full implementer return under `implementer`.
- `src/references/multitask-mode.md` and `src/agents/orchestrator.md` only point at that section: no change.

## Codebase Conventions
- Decide mode already passes the whole router return through under a `router` key (`withRouter`, `campaign-chains.js:150`); the implementer pass-through reuses that key-per-role shape (`implementer`), V-INT-03.
- Return objects are passed through unchanged; `unwrapStatus` (`:61`) is applied to the implementer return only, as today. The reviewer return is not unwrapped: its `status` enum is `complete | error`, not `STATUS_ENUM` (`unwrapStatus` would cut a `complete: ...` prefix, harmless, but it is not a reviewer contract and the AC says "unchanged").
- Data-structure orientation: `isReviewerInput` (`scripts/review-aggregate.ts:556`) is consumed at `:612`; it accepts only `status in {complete,error}` and `findings` an array. A `{verdict, findings}` object has no `status`, so it is refused. `findUnloadedAuditModules(ctx, loaded)` (`:631`, `scripts/lib/audit-module-triggers.ts:80`) takes an `AuditContext` and the reviewer's `loaded_modules` string array.

## Task Steps
Red first (V-TEST-01/02), then green.

1. **Tests (red)** in `workflows/campaign-chains.test.ts`, in the `the workflow cannot waive a gate` block:
   - Replace the `reviewer findings reach the implement outcome` stub (`{verdict:'changes', findings}`, line ~381) with a full reviewer return `{status:'complete', findings, loaded_modules:[...], recheck:[...], verification_legs:[...]}`; assert `outcomes[0].review` toEqual that object.
   - **AC**: `isReviewerInput(outcomes[0].review)` is `true` (import the now-exported validator from `../scripts/review-aggregate.ts`), and `findUnloadedAuditModules(ctx, review.loaded_modules)` returns `[]` for an `AuditContext` whose triggers hold only for modules the stub lists (use a docs-governance context triggering `10-companion-file-audit.md`; pick the module and context from `scripts/lib/audit-module-triggers.ts` `AUDIT_MODULE_TRIGGERS`, never a hard-coded guess).
   - **AC**: `isReviewerInput({verdict:'LGTM', findings:[]})` is `false` (the old shape is refused), pinning the aggregate side of the contract.
   - **AC**: the `schema` the workflow passes on the review `agent` call has `required` equal to `['status','findings']` and `properties` containing `recheck`, `verification`, `verification_legs`, `loaded_modules` (and `criteria`, `error`; see step 2).
   - **AC**: the review prompt contains `reviewer-schemas.md` and `loaded_modules`.
   - Implementer leg: the implement stub returns `{status:'complete', pr_number:7, evidence:{command:'c',result:'r'}, decision_records:[{kind:'root-cause'}]}`; assert `outcomes[0].implementer` toEqual it, and that the `schema` passed on the implement call declares `decision_records`, `evidence`, `branch`, `tests_passed`, `touch_paths_honored`, `ac_results`, `new_findings`, `filed_issues`.
   - Update the other `{verdict: 'LGTM'}` review stubs (lines ~55, 268, 281) to `{status:'complete', findings:[]}` so no test keeps the retired shape.
2. **`REVIEW_SCHEMA`** (`campaign-chains.js:49`): `required: ['status','findings']`; properties `status` (enum `['complete','error']`), `findings` (array of object), `error` (string), `recheck`, `verification`, `verification_legs`, `criteria` (arrays of object), `loaded_modules` (array of string). `criteria` and `error` are not named in the issue but belong to the same `reviewer-schemas.md` § Reviewer return and have the identical drop failure (a batch PR's `criteria` is required for LGTM; `review-aggregate.ts` refuses a batch PR without it): leaving them out re-creates this bug one field over. Update the comment above it ("`findings` is passed through untouched" becomes "the reviewer's whole return").
3. **`IMPL_SCHEMA`** (`:43`): keep `required: ['status']` and the `STATUS_ENUM` status; add every other field of `implementer-schemas.md` § Implementer (`pr_number`, `branch`, `tests_passed`, `touch_paths_honored`, `execution_mode`, `task_type`, `escalation_trigger`, `blocked_step`, `evidence`, `new_findings`, `filed_issues`, `decision_records`, `sprint_contract_status`, `ac_results`, `visual_evidence`, `companion_repairs`, `conflict_hunks`) with loose types (`OBJECT` / arrays of object / string / boolean). Do not tighten `status` to the implementer's own `error` value: the workflow's `STATUS_ENUM` is existing behaviour, out of scope.
4. **Reviewer prompt** (`:213`): ask for the `reviewer-schemas.md` return shape (`{status, findings, ...}`, not `verdict`), and instruct: Read every on-demand audit module from `reviewer.md` § On-demand audit modules whose `Load when` holds for the diff, and list each one's file name in `loaded_modules`. The modules are named by pointing at that section, not by a copied list in the workflow, because the list lives in `AUDIT_MODULE_TRIGGERS` and a second copy would drift (V-DRY-01); `review-aggregate.ts --audit-context-file` stays the check that a trigger was not skipped.
5. **Outcome** (`:217`): `review` is the reviewer return unchanged (no field picked or renamed); add `implementer: done` beside it. Only the `implement` outcome carries it; the park paths are unchanged (YAGNI: no consumer reads an implementer return from a parked issue today).
6. **Export** `isReviewerInput` in `scripts/review-aggregate.ts` (`export function`); the CLI body is behind `import.meta.main`, so importing runs nothing.
7. **Doc** `src/references/claude-code-native.md` lines ~137-139: `review` is the reviewer's full return (`reviewer-schemas.md` § Reviewer), written to a file as is for `review-aggregate.ts --reviewer-file`; `implementer` is the implementer's full return (`implementer-schemas.md` § Implementer), so `decision_records` and `evidence` are available for the V-FIX-01 cross-check.
8. Run `bun run build` to regenerate the dist trees (they are committed), then the focused tests only: `bun test workflows/campaign-chains.test.ts` and `bun test scripts/review-aggregate.test.ts` through `with-test-lock`; the full verify runs on CI (ci-first rule).

## Execution Strategy & Stop Conditions
- If `isReviewerInput` already rejects the stub review after step 2, stop and re-read `reviewer-schemas.md`: the schema and the validator disagree and the test is the arbiter, not the schema comment.
- If the red tests in step 1 pass before steps 2-5 are applied, halt: the test is unfalsifiable (V-TEST-11); fix the test first.
- If `bun run build` changes any file outside the declared Touch-Paths and its generated dist trees, revert that change and halt.

## Open assumptions (no `[NEEDS CLARIFICATION]` raised)
- Key name `implementer` for the implementer pass-through follows `router`; the AC does not fix a name.
- The reviewer return is not run through `unwrapStatus`; if the harness delivers a stringified reviewer return the same way it did for implementer (#2017-era fix), that is a separate issue.
