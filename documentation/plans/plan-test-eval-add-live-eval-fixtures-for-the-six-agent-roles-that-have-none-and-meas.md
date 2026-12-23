---
type: plan
summary: "test(eval): add live eval fixtures for the six agent roles that have none, and measure their effort"
status: archived
outcome: implemented
review_trigger: "on issue-close #2820"
created: 2026-12-23
last_updated: 2026-12-23
issue: "#2820"
---

# Plan - Issue #2820

## Objective
Every agent role has a live eval fixture whose assertions tell a right decision from a wrong one, or a written reason why it has none, and the effort of each role with a fixture is measured.

## Touch-Paths
- `fixtures/evals/workers/coordinator-chat-triage/**`
- `fixtures/evals/workers/orchestrator-worker-returns/**`
- `fixtures/evals/workers/planner-low-roi-gate/**`
- `fixtures/evals/workers/hunter-verify-candidates/**`
- `fixtures/evals/workers/investigator-wrong-total/**`
- `fixtures/evals/coverage-map.json`
- `fixtures/evals/exemption-budget.json`
- `fixtures/evals/fixtures.lock.json`
- `scripts/lib/eval/assertions.ts`
- `scripts/lib/eval/assertions.test.ts`
- `scripts/lib/eval/assertions-and-mutants.test.ts`
- `scripts/lib/eval/trace-mutator.ts`
- `scripts/checks/agents.check.ts`
- `documentation/reference/behavioural-eval-harness.md`
- `documentation/reference/enforcement-inventory.json`

## Documentation Impact
`behavioural-eval-harness.md` § Effort measurement holds the numbers, what they cannot show, and the reason why the auditor has no fixture. The rationale of `AGENT_FRONTMATTER_POLICY` points there.

## Critical Files
- `scripts/lib/eval/assertions.ts`
- `fixtures/evals/workers/coordinator-chat-triage/fixture.json`

## Codebase Conventions
- An assertion lives in `ASSERTIONS` and has a mutator in `trace-mutator.ts`; a trace it cannot judge throws `Unjudgeable`.
- Transcripts are recorded with `eval:record` and never written by hand.
- `pendingFixture` in the exemption budget only goes down.

## Database/API Schema Changes
None. Two assertions are added, `resultRow` and `resultRowCount`.

## Execution Strategy & Stop Conditions
- The sandbox denies spawning and most scripts, so each fixture asks for the decisions of its role as JSON and judges those, one assertion per decision.
- Nothing is recorded before the recorder confines the commands of a run (#2977).
- A fixture claims a V-code in the coverage map only when it proves that rule. The investigator's fixture is not mapped to `V-FIX-01`, which is about the reviewer's audit of a fix.
- If a recorded answer differs from the expected one, settle from the seeded code and the agent's rules which of the two is wrong before changing either.
- No `effort` setting changes on three runs per level.

## Issue acceptance criteria and checks
| # | criterion | check |
|---|---|---|
| 1 | The coordinator has a live fixture that separates a right triage call from a wrong one | `eval:replay`; changing any one of its eight calls in the recorded answer fails an assertion |
| 2 | The other five roles have a fixture, or a recorded reason | four fixtures in `eval:replay`; the reason for the auditor in the harness document |
| 3 | Each new fixture is measured at low, medium and high, and the result is in the rationale | the table in the harness document, and the comment on `AGENT_FRONTMATTER_POLICY` |

## Task Breakdown
- [x] **Add `resultRow` and `resultRowCount`**. — **AC**: `assertions.test.ts` covers a match, a mismatch, a row too many and a result that cannot be judged.
- [x] **Write and record the five fixtures**. — **AC**: rows 1 and 2 hold.
- [x] **Measure and write down the effort of each role**. — **AC**: row 3 holds.

## Sprint Contract
Done means the acceptance criteria of the three tasks above.
