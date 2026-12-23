---
type: plan
summary: "fix(implementer): check that staged documents were carried before handing back"
status: archived
outcome: implemented
review_trigger: "on issue-close #2855"
created: 2026-12-23
last_updated: 2026-12-23
issue: "#2855"
track: quick
supersedes_adr: null
---

# Plan - Issue #2855

## Objective
The implementer finds a staged document that was not carried before it hands back, not the reviewer one round later.

## Base
It extends the command list that the first slice of #2827 adds (`scripts/lib/eval/gate-permission.ts`). Start after that merges, or a recorded run would be refused the new step.

## Root cause
The implementer playbook runs the artifact check for the dispatch phase only. The check of the pull request phase exists, but only the reviewer's audit names it.

Harder alternative: make `carry-staged-artifacts.ts` check itself. Rejected: the failure is a carry that was not run, so the check must not depend on it.

## Touch-Paths
- `src/references/gates/10-carry-staged-artifacts.md`
- `src/references/phase-implement.md`
- `scripts/carry-check-step.test.ts`
- `scripts/lib/eval/gate-permission.ts`
- `scripts/lib/eval/gate-permission.test.ts`
- `documentation/reference/behavioural-eval-harness.md`

Plus all generated dist trees per `scripts/lib/build/targets.ts` and the eval lock.

## Documentation Impact
The two playbook files, and the sentence of the eval harness reference that names the commands a recorded run may start.

## Issue acceptance criteria, red tests and mutations
| # | criterion | red test | mutation |
|---|---|---|---|
| 1 | The playbook runs the check after the carry and before every hand-back, and a refusal means carry again | `carry-check-step.test.ts`: the composed implementer has the command after the commit bullet of the carry, and the refusal text | drop the step |
| 2 | The changed files come from git against the base | same file: the command is `git diff --name-only <base>...HEAD`; and a run on a real temporary repository gives exit 1 before the carry and 0 after it | use `gh pr diff` |
| 3 | A recorded run may start the check | `gate-permission.test.ts`: the command is allowed with a file in the sandbox and refused with one outside | drop the flag from the list |

## Task Breakdown
- [ ] **Failing tests**: the three rows. — **AC**: each fails for the missing step.
- [ ] **Step and permission**: the bullet, the pointer in step 6, the two flags. — **AC**: all three rows pass.
- [ ] **Build and lock**: `bun run build`, `bun run eval:lock write`. — **AC**: `bun run verify` passes.

## Execution Strategy & Stop Conditions
- If the implementer prompt budget is exceeded, stop and shorten the bullet, never the other gates.
- If #2827's first slice changes the shape of its command list before it merges, stop and re-plan row 3.
