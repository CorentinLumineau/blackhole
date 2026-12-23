---
type: plan
summary: "fix(eval): drop the seed label of a recorded worker fixture, and make the score baseline match main"
status: archived
outcome: implemented
review_trigger: "on issue-close #3023"
created: 2026-12-23
last_updated: 2026-12-23
issue: "#3023"
---

# Plan - Issue #3023

## Objective
A recorded worker fixture no longer calls itself a synthetic seed, and `eval:score --compare` passes on `main` against a baseline that was written on purpose.

## Touch-Paths
- `scripts/eval-record.ts`
- `scripts/eval-record.test.ts`
- `fixtures/evals/score-baseline.json`

## Documentation Impact
None: the harness document already says that a fixture without the label is a recording.

## Critical Files
- `scripts/eval-record.ts`

## Codebase Conventions
- The recorder rewrites `meta.json` of a reviewer fixture; the worker label sits in `fixture.json`, outside `specHash`.
- The baseline is written by `eval:score --write-baseline`, never by hand.

## Database/API Schema Changes
None.

## Execution Strategy & Stop Conditions
- After #3015 and #3022, which change what the score counts.
- If the comparison names a row other than those of removed codes and new recordings, find its cause before writing the baseline.

## Issue acceptance criteria and checks
| # | criterion | check |
|---|---|---|
| 1 | Recording a worker fixture drops its label | `eval-record.test.ts` |
| 2 | `eval:score --compare` passes; the pull request names every changed number | the command, and the diff of the baseline |

## Task Breakdown
- [ ] **Drop the label for both kinds of fixture with one function**. — **AC**: row 1 holds.
- [ ] **Write the baseline and explain each changed number**. — **AC**: row 2 holds.

## Sprint Contract
Done means the acceptance criteria of the two tasks above.
