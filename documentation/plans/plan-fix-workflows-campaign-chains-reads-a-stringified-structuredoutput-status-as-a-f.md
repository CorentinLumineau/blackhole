---
type: plan
summary: "Make campaign-chains tolerate a stringified StructuredOutput status and a wrapped router route (issue #2003): status enum plus unwrapStatus/unwrapRoute helpers, failing-first tests"
status: archived
outcome: implemented
review_trigger: "on issue-close #2003"
created: 2026-12-06
last_updated: 2026-12-06
---
# Plan - Issue #2003: campaign-chains reads a stringified StructuredOutput status as a failed investigator

## Objective
Make `workflows/campaign-chains.js` (repo-root source; `src/workflows/` does not exist, `trees.ts:48` ships it to the Claude trees) robust to two malformed StructuredOutput shapes: (1) `status` returned as a JSON-object string, which reads as a failed investigator/planner/implementer although the work was done; (2) the router's `route` field holding the whole router return object (`{status, route, trigger, local_analyze}`), which makes `classify` read `needs_*` on the wrapper and silently return `implement` (a `needs_design: true` route would be misclassified).

Pareto: Gain 6, Effort 2, Priority 6 x 9 = 54 (>= 30, proceed).

Root cause: `DONE_SCHEMA`/`IMPL_SCHEMA` accept any string for `status` (`campaign-chains.js:27,37`), and `ROUTE_SCHEMA` accepts any object for `route` (`:26`); the strict `!== 'complete'` comparisons (`:117,123,131,163`) and `classify` (`:48`) trust the value. Harder alternative considered: enum-only. It makes the harness retry the StructuredOutput call, but a retry is not guaranteed to succeed and it does not cover the route wrapper (which is a valid object), so the code-side unwrap stays as the guarantee.

## Touch-Paths
Line numbers are at `plan_base_commit`.
- `workflows/campaign-chains.js:26-39` (schemas: `status` gets `enum: ['complete','blocked','partial']` in `DONE_SCHEMA` and `IMPL_SCHEMA`), `:48-54` (`classify`), `:97-104` (`routeIssue` return), `:117,123,131,163` (status reads)
- `workflows/campaign-chains.test.ts` (new failing-first tests in `describe('decide mode')`, plus one in dispatch)
- Generated, never hand-edited: all generated dist trees per `scripts/lib/build/targets.ts`, via `bun run build` (this includes `.claude/workflows/campaign-chains.js` and `plugins/blackhole-claude/workflows/campaign-chains.js`)
- Not touched: `ROUTE_FLAGS_*`, `passesGate`, `GATE_SCHEMA`, `REVIEW_SCHEMA`, any script under `scripts/`, any `src/` doc.

## Documentation Impact
None - no behaviour a doc describes changes; the contract (`status: complete`) is unchanged, only malformed returns are now tolerated.

## Task Steps
1. Failing tests first (all in `workflows/campaign-chains.test.ts`, using the existing `run`/`answer` harness):
   - **AC (a)**: a decide issue with `route: {needs_research: true}` whose investigator stub returns `{status: '{"status":"complete","note_path":"x","sub_mode":"research"}'}` yields `outcome: 'investigate'`, not `error`. Same for the planner call (`{status: <stringified>}`) in the same chain.
   - **AC (b)**: an unrouted issue (`route: null`) whose router stub returns `{route: {status:'routed', route:{needs_design:true}, trigger:'initial', local_analyze:null}}` yields `outcome: 'design-concept'` and `outcomes[0].route` equals the inner `{needs_design: true}` object (not the wrapper). A second case with the inner route all-false still yields `implement` with the inner route.
   - **AC (c)**: `DONE_SCHEMA` and `IMPL_SCHEMA` carry the enum: assert on `opts.schema.properties.status.enum` of the investigator call and the implement call (schema is passed via `opts`, so the existing harness sees it). Call-site check: read the schema from `calls`, not from source text.
   - **AC (d)**: a dispatch issue whose implementer stub returns `{status: '{"status":"complete","pr_number":7}', pr_number: 7}` still reaches review (`outcome: 'implement'`).
   Run only this file (`bun test workflows/campaign-chains.test.ts`, via `with-test-lock`) and confirm red before the fix.
2. Add one helper beside `classify`: `unwrapStatus(result)` returns `result` unchanged unless `typeof result.status === 'string'` and it `JSON.parse`s (try/catch) to an object with a string `status`; then returns `{...result, ...parsed}`. Apply it at the four status reads (`note`, `plan`, `staged`, `done`) and nowhere else (no wrapper around `agent`).
3. Add `unwrapRoute(route)` beside it: if `route` is an object whose own `route` property is an object, return that inner object, else return `route` unchanged. Apply it in `routeIssue` (`return unwrapRoute(got.route)`) so `classify` and every returned `route` see the inner flags. Do not apply it to `it.route` from args (the orchestrator records and passes routes already unwrapped).
4. Enum in `DONE_SCHEMA` and `IMPL_SCHEMA`: `status: { type: 'string', enum: ['complete', 'blocked', 'partial'] }`. Do not change `ROUTE_SCHEMA` (unwrapping, not a stricter schema, is the chosen fix: a stricter schema requiring the inner flags would hard-fail a run the unwrap recovers).
5. `bun run build` to regenerate the dist trees; commit them with the source.

## Acceptance Criteria (machine-verifiable)
- AC (a), (b), (c), (d) above pass in `bun test workflows/campaign-chains.test.ts`; each was red before step 2-4 (TDD red-before-green evidence in the PR).
- All pre-existing tests in that file still pass (FIXTURES table unchanged).
- `bun run build` leaves `git diff --exit-code` clean afterwards, and `.claude/workflows/campaign-chains.js` equals `workflows/campaign-chains.js` (`workflows-ship.test.ts` already pins the copy).

## Codebase Conventions
- The script is plain JS evaluated as an async function body (test harness: `new AsyncFunction(..., body)`); no `export` besides `meta`, so helpers are `const` arrow functions at module scope like `classify`/`passesGate`.
- Comment discipline: rationale once, at the helper definition; no issue numbers in source comments.
- Tests reuse `run`, `answer`, `byRole`, `BASE`; no new harness.

## Discovered, not in scope (orchestrator to file)
Decide mode never runs the planner for an `implement` outcome (`decideOne` returns `implement` straight after `classify`, `campaign-chains.js:134-136`), yet the dispatch route-artifacts gate requires a staged `plan` artifact. Every implement-classified issue therefore fails V-AUTO-03 at dispatch unless the orchestrator plans it separately. No fix planned here.

## Quality notes
V-KISS-01: two small pure helpers, no new abstraction layer. V-INT-02: nothing reimplemented. Touch-paths declared (V-SCOPE-02); no public API/schema contract change beyond the enum tightening (V-API-01 n/a).
