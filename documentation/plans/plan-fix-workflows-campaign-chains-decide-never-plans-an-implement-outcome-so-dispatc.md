---
type: plan
summary: "Make campaign-chains decide run the planner for implement outcomes so dispatch passes V-AUTO-03"
status: archived
outcome: implemented
review_trigger: "on issue-close #2005"
created: 2026-12-06
last_updated: 2026-12-06
---

# Plan - Issue #2005

## Objective
In `campaign-chains` decide mode, an issue classified `implement` returns with no staged plan, so the dispatch gate (`route-artifacts.ts --phase dispatch`) always refuses it with V-AUTO-03. Make `decideOne` run the planner for an `implement` outcome and return `implement` only after the planner reports `complete`.

## Touch-Paths
- `workflows/campaign-chains.js`
- `workflows/campaign-chains.test.ts`
- `src/references/claude-code-native.md`

Plus all generated dist trees per `scripts/lib/build/targets.ts` (the `.claude/workflows/` and `plugins/blackhole-claude/workflows/` copies are build output: regenerate with `bun run build`, never hand-edit).

## Documentation Impact
`src/references/claude-code-native.md` § Claude Code (decide description). No other companion doc.

## Task Steps
1. Write the failing test first in `workflows/campaign-chains.test.ts` (`describe('decide mode')`): an `implement`-route issue (`route: {}`) spawns exactly one `planner` call, labelled `plan #N`, and returns `outcome: 'implement'` with the route unchanged. Add: planner status `blocked` or null returns `outcome: 'error'`. Confirm it fails at the current head.
2. In `decideOne`, replace the bare `return { outcome: 'implement', route }` with a planner spawn mirroring the investigate branch (same `agentType: role('planner')`, `model: 'sonnet'`, `phase: 'Decide'`, `schema: DONE_SCHEMA`, via `unwrapStatus`). Pass the route's `plan_mode` in the prompt (`Plan mode: ${route.plan_mode}`, omitted when absent). Non-`complete` returns `failed(it, 'planner returned ...')`. Extract the shared plan spawn into one local helper used by both the investigate and implement branches (V-DRY-01), not a second copy.
3. Update existing decide tests whose expectations assume no planner on implement (`calls.map(roleOf)` lists, the "no implementer" and pinned-call tests) only where they now legitimately see a planner call; the `answer()` stub already returns `{status:'complete'}` for `plan` labels.
4. Edit `src/references/claude-code-native.md` § Claude Code: decide "routes, investigates and plans each issue" becomes planning every non-park issue (investigate, design-concept excepted: design stages its own artifact), noting an implement outcome now carries a staged plan.
5. Run `bun run build` to regenerate the workflow copies; confirm `workflows-ship.test.ts` still passes. Run the one focused spec `workflows/campaign-chains.test.ts` through `with-test-lock` (CI runs the rest).

## Acceptance Criteria (machine-verifiable)
- **AC1**: decide on `{issue: 5, route: {}}` produces a `planner` call and `outcomes[0].outcome === 'implement'`; planner `blocked`/null gives `outcome: 'error'` — test: `workflows/campaign-chains.test.ts`.
- **AC2**: the new test fails at `937e18238` (red) and passes after the change.
- **AC3**: `grep -n "plans every" src/references/claude-code-native.md` style check: the decide bullet no longer says decide plans only investigated issues; `bun run build` leaves `.claude/workflows/campaign-chains.js` byte-identical to `workflows/campaign-chains.js`.

## Sprint Contract
Smallest change: one planner spawn in one function plus one doc sentence. No new flags, no new schema. Scope sweep: no refactor of dispatch.
