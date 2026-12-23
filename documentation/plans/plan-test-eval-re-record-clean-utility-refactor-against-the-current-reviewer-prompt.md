---
type: plan
summary: "test(eval): re-record clean-utility-refactor against the current reviewer prompt"
status: archived
outcome: implemented
review_trigger: "on issue-close #2891"
created: 2026-12-23
last_updated: 2026-12-23
issue: "#2891"
track: quick
supersedes_adr: null
---

# Plan - Issue #2891

## Objective
The clean reviewer fixture is a recording of the current reviewer prompt again, so reviewer live coverage is 1.

## Touch-Paths
- `fixtures/evals/clean/clean-utility-refactor/meta.json`
- `fixtures/evals/clean/clean-utility-refactor/transcript.jsonl`
- `fixtures/evals/score-baseline.json`

## Documentation Impact
None: the harness document already describes recording.

## Critical Files
- `fixtures/evals/score-baseline.json`

## Codebase Conventions
- A transcript is written by `eval:record` only, never by hand.
- The baseline is written by `eval:score --write-baseline`, which refuses failing assertions and a stale lock.

## Database/API Schema Changes
None.

## Execution Strategy & Stop Conditions
- If the new recording holds a blocking finding, stop: the reviewer prompt then has a false positive to fix first.
- If the transcript holds a home path, a host name or an account, stop: the sanitizer has a gap.

## Issue acceptance criteria and checks
| # | criterion | check |
|---|---|---|
| 1 | The fixture is recorded on a clean, built checkout | `bun run eval:record --only clean-utility-refactor`, which refuses an unbuilt plugin |
| 2 | The lock no longer lists it and the baseline shows the coverage | `eval:lock check` is fresh; `eval:score --compare` reports covered 1, notReRecorded 0 |

## Task Breakdown
- [ ] **Record**: run the recorder, read the transcript. — **AC**: rows 1 and 2 hold and `eval:replay` passes 8 of 8.

## Sprint Contract
Done means the acceptance criterion of the one task above.
