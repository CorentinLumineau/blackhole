---
type: plan
summary: "The design switch has one rule: only false turns it off, and an absent key means on"
status: archived
outcome: implemented
review_trigger: "on issue-close #3204"
created: 2026-12-25
last_updated: 2026-12-25
issue: "#3204"
track: quick
supersedes_adr: null
---

# Plan - Issue #3204

## Objective
Every text of the design track gives the same result for a config without an `autonomy` block: the design is scored, and a `ready` verdict is promoted. The recorded owner approval before dispatch (ADR-069) stays as it is.

## Touch-Paths
- `src/references/planner-tracks/04-design-track.md`
- `src/references/planner-tracks/05-brainstorm-track.md`
- `src/references/worker-schemas.md`
- `src/references/orchestrator-dispatch.md`
- `src/references/blackhole-vcodes.md`
- `src/agents/planner.md`
- `src/agents/router.md`
- `fixtures/evals/**`
- `documentation/reference/enforcement-inventory.json`
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
The changed files are the documentation. `src/references/config-template.md` already gives the default `true` and stays unchanged; the other texts point to it.

## Root cause
ADR-010 put the switch behind a master switch, so an absent block meant off. ADR-014 removed the master switch and left `design_autonomy` on by default. The config document, the code and two later paragraphs follow that. The paragraphs that test for `true` were left.

- **Chosen**: "not `false`" everywhere, with the default named once, in the config document.
- **Rejected**: "is `true`", with an absent block meaning off. It contradicts the config document, `launch-config-rows.ts` and every campaign that runs without the block.
- **Also**: the two texts that name only the `needs_design` flag as a reason to park get the words that `phase-review.md` and `phase-catchup.md` have since #3203: "set, or design confidence below 70".

## Task Breakdown
- [ ] **Texts**: the four places that test for `true` and the two that call an absent block off; the places that call the design block unconditional; the two old descriptions of the low-confidence rule. — **AC**: no text under `src/` tests `design_autonomy` for `true` or calls the design block unconditional; the ADR-069 sentences are unchanged.
- [ ] **Evaluations**: write the fixture lock and the enforcement inventory again. New recordings are left to a run the owner approves; their absence is advisory. — **AC**: `eval:lock check` and `eval:inventory --check` pass.
