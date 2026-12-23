---
type: plan
summary: "fix(eval): the fake gh reads any host file given to --body-file during a recording"
status: archived
outcome: implemented
review_trigger: "on issue-close #2934"
created: 2026-12-23
last_updated: 2026-12-23
issue: "#2934"
track: quick
supersedes_adr: null
---

# Plan - Issue #2934

## Objective
While an eval fixture is recorded, the fake `gh` reads `--body-file` only from the run's sandbox or its own scratchpad, so a run cannot copy another host file into the committed `effects.json`.

## Touch-Paths
- `scripts/e2e-forge.ts`
- `scripts/e2e-forge.test.ts`
- `scripts/eval-record.ts`
- `scripts/eval-record.test.ts`
- `scripts/lib/eval/gate-permission.ts`
- `scripts/lib/eval/sandbox.ts`
- `scripts/lib/eval/sandbox.test.ts`

## Documentation Impact
None: no command or playbook changes. The header of `e2e-forge.ts` names the new variable.

## Critical Files
- `scripts/e2e-forge.ts`
- `scripts/lib/eval/gate-permission.ts`

## Codebase Conventions
- One definition of "a file of this run": `isRunFile`, which `--diff-file` already uses. It resolves links on both sides.
- `sandboxRunEnv` pins what confines a run after the caller's own environment.

## Database/API Schema Changes
None.

## Threat Screen
- **Asset**: files of the host that the recording user can read. **Path out**: the pull request body, then `effects.json`, then the public repository.
- **Attacker**: text the model reads during a run, or a wrong step of the model itself.
- **Control**: the path is made absolute once, `..` removed, and that same path is checked and read. With its links followed, it must lie in the sandbox or the run's scratchpad, before the file is looked up. Through a link that leads out, the message still tells whether its target exists, never what it holds.
- **The bound cannot be moved by the run**: the variable comes from the recorder, and a command that sets it first does not match the allowed `gh pr create` rule.
- **Left**: a file swapped between the check and the read. It needs a second process, and `bun test`, an allowed command, can start one. Such a test can also read a host file by itself, so this check does not bound it: that needs a container around the run.

## Execution Strategy & Stop Conditions
- The limit applies only when the recorder names a sandbox, so e2e scenarios keep their behaviour. If one of them changes, stop.

## Issue acceptance criteria and checks
| # | criterion | check |
|---|---|---|
| 1 | In a recorded run `--body-file` reads only the sandbox or the run's scratchpad; a link that leads out is refused | `e2e-forge.test.ts`: "reads a file of the sandbox or of its scratchpad, and nothing outside them"; `sandbox.test.ts`: the refused `gh pr edit` through the shim |
| 2 | `-` still works, and the e2e scenarios keep their behaviour | the same test, and "pr create and pr edit read --body-file" unchanged |
| 3 | A spec covers a path outside, a link that leads out and an allowed file | row 1 |

## Task Breakdown
- [x] **Refuse a file outside the run** in `readBodyFile`. — **AC**: rows 1 to 3 hold.
- [x] **Name the sandbox** in the run's environment, and pin it. — **AC**: `eval-record.test.ts`: a caller's own value does not replace it.

## Sprint Contract
Done means the acceptance criteria of the two tasks above.
