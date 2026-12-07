---
type: plan
summary: "Plan: campaign-chains decide returns the full router return so record-route accepts it unchanged"
status: archived
outcome: implemented
review_trigger: "on issue-close #2026"
created: 2026-12-07
last_updated: 2026-12-07
issue: "#2026"
---

# Plan - Issue #2026

## Objective
`campaign-chains` `decide` must hand the orchestrator the full router return (`status`, `route`, `trigger`, `local_analyze`) on each outcome, so `record-route.ts --route-file` accepts it unchanged. Today `ROUTE_SCHEMA` requires only `{route}` and outcomes carry only the classified route, which `record-route` refuses (`status: required`, `trigger: required`).

Root cause: the workflow schema and `routeIssue` discard the router's `status`/`trigger`/`local_analyze`, though `scripts/lib/worker-json/validators/router.ts` (`validateRouter`, called by `planRecordRoute` at `scripts/lib/record-route.ts:30`) requires them. Fix at the source (schema + passthrough), not by rebuilding fields in the orchestrator.

## Touch-Paths
- `workflows/campaign-chains.js`
- `workflows/campaign-chains.test.ts`
- `src/references/claude-code-native.md` (plus all generated dist trees per `scripts/lib/build/targets.ts`)

## Documentation Impact
`src/references/claude-code-native.md` § Claude Code, steps 1-2 (the campaign-chains description): update in this PR. No ADR, ARCHITECTURE.md or DESIGN.md impact.

## Task Steps
1. **Tests first** in `workflows/campaign-chains.test.ts` (red before green):
   - **AC**: `decide` on an unrouted issue whose router stub returns `{status:'routed', route, trigger:'initial', local_analyze:null}` yields `outcomes[0].router` deep-equal to that object, with `outcomes[0].route` still the inner flags (cover park, design-concept, implement outcomes; for investigate the router object is the post-investigation re-route's).
   - **AC**: the router call's `opts.schema.required` equals `['status','route','trigger','local_analyze']` and `local_analyze` accepts `null`.
   - **AC**: write `outcomes[0].router` to a file and call `planRecordRoute` (`scripts/lib/record-route.ts`) with it and a queue holding the issue: `ok: true`. Feed the bare `outcomes[0].route` instead: `ok: false` with reason containing `invalid router return: status: required`.
   - Existing wrapped-route tests (`a route wrapped in the whole router return...`) keep passing; when the router wrapped its return inside `route`, `router` is that inner whole return. Update the `answer`/stub `route` return to the full shape where needed. An issue arriving with a pre-supplied `route` (no router call) carries no `router` key, so the existing `toEqual({issue, outcome:'implement', route})` stays valid.
2. **Implement** in `workflows/campaign-chains.js`:
   - `ROUTE_SCHEMA`: properties `status` (string), `route` (object), `trigger` (string), `local_analyze` (object or null); `required: ['status','route','trigger','local_analyze']`.
   - `routeIssue` returns `{ route: unwrapRoute(got.route), router }` where `router` is the whole return (the inner wrapper when `got.route` is itself a whole return, per `unwrapRoute`'s existing case).
   - `decideOne` threads `router` into each outcome it builds from `routeIssue` (park, investigate re-route, design-concept, implement); omit the key when the route came from `it.route`. `dispatchOne` is unchanged (it never routes).
3. **Docs**: in `src/references/claude-code-native.md` state that `decide` returns `outcomes[].router` (the complete router return) beside `route`, and that step 2 writes `outcomes[N].router` to the `--route-file`, never `route`. Update the header comment of `workflows/campaign-chains.js` if it describes the return shape.
4. **Verify (CI-first)**: locally run only `bun test workflows/campaign-chains.test.ts` and `bun test scripts/record-route.test.ts` through `with-test-lock`; run `bun run build` to regenerate dist trees; push and read CI for `bun run verify`.

## Quality notes
- Pareto: Gain 5, Effort 2, Priority 5 x 9 = 45 (>= 30).
- Not planned: changing `record-route.ts` or the validator (they are correct), a `reviewer` equivalent (separate issue, not in this AC set).
- Sweep AC: none.
