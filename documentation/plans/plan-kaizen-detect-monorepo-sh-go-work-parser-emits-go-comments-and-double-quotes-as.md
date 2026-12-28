---
type: plan
summary: "The go.work reader drops comments and quotes from package paths"
status: archived
review_trigger: "on issue-close #3896"
created: 2026-12-28
last_updated: 2026-12-28
issue: "#3896"
outcome: implemented
track: quick
supersedes_adr: null
---

# Plan - Issue #3896

## Objective
`detect-monorepo.sh` prints clean package paths for every spelling of a `use` line that Go accepts in `go.work`.

## Root cause
The `awk` program prints the text of a `use` line as it stands. `//` comments and quotes stay in it, and a leading quote also keeps `./` from being removed.

## Design decisions
- **One cleaning function for both forms**, the block and the single line: cut the comment, trim white space, take off the quotes. Go ends a word at `//` wherever it stands outside quotes, so cutting there is right.
- **Both quote characters** Go allows are taken off: `"` and the backquote.
- **Plain POSIX `awk`**, as now: the script runs on hosts without GNU tools.

## Touch-Paths
- `scripts/detect-monorepo.sh`
- `scripts/detect-monorepo.test.ts`

The build ships no copy of this script.

## Documentation Impact
None: the output format in the script's header does not change.

## Issue acceptance criteria, red tests and mutations
In `scripts/detect-monorepo.test.ts`.

| # | criterion | red test | mutation it must kill |
|---|---|---|---|
| 1 | Block form | the `go.work` of the issue gives `packages=mod-a,mod-b,mod-c` | drop the comment cut, or the quote removal |
| 2 | Single line | `use "./mod-a" // web` and a backquoted path, each with trailing white space or a carriage return, give clean paths | clean the block form only |
| 3 | Comments alone | a `use` block that holds only a comment prints no `packages=` line | print an empty path |

## Task Breakdown
- [ ] **Failing tests**: rows 1 to 3. — **AC**: each fails on the base commit.
- [ ] **Script**: the cleaning function, used by both forms. — **AC**: all rows and the existing cases pass.

## Execution Strategy & Stop Conditions
- If the reader needs more than the one function, stop: a full parser is not in scope.

## Rollback
Revert the pull request.
