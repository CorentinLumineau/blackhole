---
type: plan
summary: "fix(eval): --body-file is checked and read as two different paths when a link comes before .."
status: archived
outcome: implemented
review_trigger: "on issue-close #2975"
created: 2026-12-23
last_updated: 2026-12-23
issue: "#2975"
track: quick
supersedes_adr: null
---

# Plan - Issue #2975

## Objective
The fake `gh` reads the same `--body-file` path that it checked, so a link followed by `..` cannot take a recorded run out of its sandbox.

## Touch-Paths
- `scripts/e2e-forge.ts`
- `scripts/e2e-forge.test.ts`
- `documentation/plans/plan-fix-eval-the-fake-gh-reads-any-host-file-given-to-body-file-during-a-recording.md`

## Documentation Impact
The threat screen of #2934 said that the path read was resolved with its links, and that no allowed command starts a second process. Both are corrected.

## Critical Files
- `scripts/e2e-forge.ts`

## Codebase Conventions
- One definition of "a file of this run": `isRunFile`. It is not changed: its caller now passes the path it also opens.

## Database/API Schema Changes
None.

## Threat Screen
- **Asset**: files of the host that the recording user can read. **Path out**: the pull request body, then `effects.json`, then the public repository.
- **Gap**: `path.resolve` removes `..` as text, while the system follows a link before it applies `..`. The check and the read could name two different files.
- **Control**: the path is made absolute once; the check, the lookup and the read all use it.
- **Left**: a `bun test` written by the model reads host files by itself, with or without this check. #2977 tracks a container around the run.

## Execution Strategy & Stop Conditions
- With no sandbox named, a path that names a file directly reads as before. Only a path with `..` or a trailing slash is now cleaned up first; an empty one is still refused. If an e2e scenario changes, stop.

## Issue acceptance criteria and checks
| # | criterion | check |
|---|---|---|
| 1 | The path is resolved once; a link followed by `..` is refused | `e2e-forge.test.ts`: the `away/../secret.txt` case of "reads a file of the sandbox or of its scratchpad, and nothing outside them" |
| 2 | The plan of #2934 states what holds | its Control and Left rows |

## Task Breakdown
- [x] **Check and read one path** in `readBodyFile`. — **AC**: row 1 holds; the case fails without the change.
- [x] **Correct the plan of #2934**. — **AC**: row 2 holds.

## Sprint Contract
Done means the acceptance criteria of the two tasks above.
