---
type: plan
summary: "Skip the dispatch route-artifacts check in the decide-mode planner prompt so an implement route is not reported as partial"
status: archived
outcome: implemented
review_trigger: "on issue-close #2016"
created: 2026-12-06
last_updated: 2026-12-06
---

# Plan - Issue #2016

## Objective
Decide mode returns `outcome: implement` with the route when the plan is written. The planner spawned by `planOne` runs before the orchestrator records the route. No planner contract step runs `route-artifacts.ts --phase dispatch`, but the planner ran that check on its own initiative (the campaign docs name it as the dispatch gate), and it refuses with `V-AUTO-03: no route recorded` and the planner returns `partial`. Fix: the decide planner prompt states the route is not recorded yet and the dispatch check is skipped; the orchestrator runs it after `record-route`. Chosen over accepting `partial` in `planOne` because that would also swallow a real partial plan (a prompt-side skip changes nothing about what counts as failure).

## Touch-Paths
- `workflows/campaign-chains.js`
- `workflows/campaign-chains.test.ts`
- `src/references/claude-code-native.md`

## Documentation Impact
`src/references/claude-code-native.md` § Per-issue chain granularity: name the order (record the route, then run the dispatch check). None other.

## Task Steps
1. In `planOne` (`workflows/campaign-chains.js`), append to the planner prompt: the route is not recorded yet, so skip the `route-artifacts.ts --phase dispatch` step; the orchestrator runs it after `record-route`. Do not touch the design-track planner prompt (stages only, same skip applies only if it runs the check; leave unchanged).
2. Add a test in `workflows/campaign-chains.test.ts` next to the `an implement-route issue is planned before it is returned` test: the `plan #N` prompt contains `--phase dispatch` skip wording and `record-route`; the investigate-route planner prompt carries it too (shared `planOne`).
3. In `src/references/claude-code-native.md` add one sentence after the `--phase dispatch` paragraph: in decide mode the route is recorded first (`record-route.ts`), then the dispatch check runs.
4. Run the focused workflow test file only (CI runs the rest).

## Task Breakdown
- [ ] **Write failing test**: prompt assertion for the plan call. — **AC**: test fails before the prompt change, passes after (`bun test workflows/campaign-chains.test.ts -t "dispatch check"`).
- [ ] **Prompt change in `planOne`**. — **AC**: the plan prompt names the skipped dispatch check and `record-route`; no file outside Touch-Paths modified.
- [ ] **Docs sentence in `claude-code-native.md`**. — **AC**: `grep -n "record-route" src/references/claude-code-native.md` shows the ordering sentence.
- [ ] **Verify**: focused test file green and build output regenerated if `src/**` is built. — **AC**: test output quoted; `bun run build` leaves generated trees consistent (plus all generated dist trees per `scripts/lib/build/targets.ts`).
