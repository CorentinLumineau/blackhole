---
type: plan
summary: "Hand the green-tree API answers to jq through a pipe, and count a hung check as a miss"
status: archived
outcome: implemented
review_trigger: "on issue-close #3378"
created: 2026-12-28
last_updated: 2026-12-28
issue: "#3378"
track: quick
---

# Plan - Issue #3378

## Objective
`green-tree-pr-check.sh` finishes on Windows whatever the size of an API answer, and a green-tree check that never returns ends within minutes and leaves the job running its heavy steps.

PR #3955 (branch `claude/issue-3378`, head `d8d50180f`) already holds the fix and its specs. A review passed it with four follow-ups. The remaining work is those four only, on that branch; no behaviour changes.

## Touch-Paths
- `.github/actions/green-tree/green-tree-pr-check.sh`
- `.github/workflows/verify.yml`
- `scripts/green-tree-large-answer.test.ts`
- `scripts/green-tree-pr-check.test.ts`

Not touched: `.github/actions/green-tree/action.yml`.

## Documentation Impact
None — the change is internal to CI; the script header and workflow comments are its only documentation.

## Root cause
The likely cause, as the issue names it: Git Bash writes a here-string into a pipe before it starts the reader, so an answer just over the pipe's 65,536 bytes can fail to return. It has not been reproduced outside the original job, so the step time limit covers a hang from any cause.

## Acceptance state of the issue
- Specs give each of the three answers 65,621 bytes and run in the Windows job; they passed there on head `d8d50180f`.
- No here-string in the script carries an API answer.
- The four `id: green` steps have `timeout-minutes: 3` and `continue-on-error: true`.
- Not shown: the old script failing on Windows. The PR body says so (task 4) and claims no more.

## Task Breakdown
- [ ] **TDD Baseline Verification**: On `claude/issue-3378`, before any edit, run `bun test scripts/green-tree-large-answer.test.ts scripts/green-tree-pr-check.test.ts scripts/verify.plugin-validate-ci.test.ts`. — **AC**: exit 0, pass and fail counts quoted in the completion evidence.
- [ ] **Test header comment** (`scripts/green-tree-large-answer.test.ts`): remove `(#3378)` and the repeated here-string explanation; say that the spec runs on every OS and point to the pipe note in the header of `green-tree-pr-check.sh`. — **AC**: `grep -c '#3378' scripts/green-tree-large-answer.test.ts` prints 0; `grep -c 'before it starts' scripts/green-tree-large-answer.test.ts` prints 0; `grep -c 'green-tree-pr-check.sh' scripts/green-tree-large-answer.test.ts` is at least 1 on a comment line.
- [ ] **Script header** (`.github/actions/green-tree/green-tree-pr-check.sh`): replace "so one larger than the pipe buffer never returns" with "so one just over the pipe buffer can fail to return". — **AC**: `grep -c 'never returns' .github/actions/green-tree/green-tree-pr-check.sh` prints 0; the header holds "just over the pipe buffer can fail to return" (it may wrap across two comment lines); `bash -n` on the script exits 0.
- [ ] **Workflow comment** (`.github/workflows/verify.yml`, above the first `id: green` step's limit): replace "`hit` stays empty" with "`hit` is never `true`". — **AC**: `grep -c 'stays empty' .github/workflows/verify.yml` prints 0; `grep -c '`hit` is never `true`' .github/workflows/verify.yml` prints 1.
- [ ] **PR body `## Proof`** (PR #3955): state that the hang did not reproduce on macOS; that `verify.yml` has no `workflow_dispatch` and the old script was not run on Windows; and that the step `timeout-minutes` with `continue-on-error` makes a hang a miss whatever its cause. — **AC**: `gh pr view 3955 --json body --jq .body` shows all three statements under `## Proof`, and `Closes #3378` is still in the body.
- [ ] **Verify Integrity**: rerun the baseline command and `bun run typecheck`, then push to the PR branch. — **AC**: both exit 0 and are quoted; `git diff --name-only d8d50180f HEAD` lists only Touch-Paths; the required checks of PR #3955 pass on the new head, and the `Protocol Conformance (windows-latest)` log shows the three 65621-byte specs passing.

## Sprint Contract
Done when the four follow-ups meet their criteria, no file outside the Touch-Paths changed, and the PR's required checks are green on the new head.
