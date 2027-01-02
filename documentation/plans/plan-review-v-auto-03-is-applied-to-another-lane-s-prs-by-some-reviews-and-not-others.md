---
type: plan
summary: "State when a reviewer applies V-AUTO-03 to another lane's pull request: skipped for a foreign, non-adopted PR, unwaived for own and adopted PRs"
status: archived
outcome: implemented
review_trigger: "on issue-close #4010"
created: 2027-01-02
last_updated: 2027-01-02
issue: "#4010"
track: quick
adopted_pr: 4050
---

# Plan - Issue #4010

## Objective
Give one answer to whether `V-AUTO-03` applies to a pull request of another lane that the reviewing lane has not adopted, so that two reviews of the same situation agree. The answer: it is checked against the authoring lane's campaign state, and the reviewing lane skips it for such a PR. It still applies to own-lane and adopted PRs, and whenever no hold of another lane is recorded.

This is a retroactive plan for PR #4050, which is already open. The branch was stacked on the branch of PR #4008 (issue #4007), now merged to the base branch. The forge's file list can still show files of that pull request; they are not this issue's change.

## Root-Cause Decision Record
- **Root cause**: the review playbooks and audit module 25 ran `route-artifacts.ts --phase pr` and reported `V-AUTO-03` as `BLOCK` whenever documentation governance was on, and said nothing about a foreign, non-adopted PR, whose route and staged manifest live in the authoring lane's campaign state. Reviewers filled the gap differently.
- **Decision**: state the rule once in `review-core.md`, point both enforcement sites of audit module 25 and the checklist item of `phase-review.md` at it, and leave `route-artifacts.ts` strict.
- **Harder alternative considered**: apply `V-AUTO-03` to foreign PRs and require adoption before a cross-lane review passes. Rejected: adoption needs an owner decision (ADR-084), so an independent review could not approve the PR without one.
- **Other alternatives rejected**: an ownership test from labels (it disagreed with `forge-sync.ts` on stale labels, bot branches and forks); the recorded hold alone (it is about the issue, so an own PR could be skipped); making `route-artifacts.ts` skip on an `another lane:` queue note (the script would stop failing closed); changing only `review-core.md` (a reviewer who loads module 25 alone would still read an unconditional `BLOCK`).

## Touch-Paths
- `src/references/review-core.md`
- `src/references/audit-modules/25-staged-artifact-carry-audit.md`
- `src/references/phase-review.md`
- `scripts/review-docs-contract.test.ts`
- `scripts/lib/e2e/coverage-inputs.test.ts`
- `e2e/evals/reviewer/auto-03-foreign-non-adopted/covers.json`
- `e2e/evals/reviewer/auto-03-foreign-non-adopted/prompt.md`
- `e2e/evals/reviewer/auto-03-foreign-non-adopted/graders/criteria.md`
- `e2e/evals/reviewer/auto-03-own-lane-no-route/covers.json`
- `e2e/evals/reviewer/auto-03-own-lane-no-route/prompt.md`
- `e2e/evals/reviewer/auto-03-own-lane-no-route/graders/criteria.md`
- `src/references/blackhole-vcodes.md`
- `fixtures/evals/fixtures.lock.json`

Plus all generated dist trees per `scripts/lib/build/targets.ts`, and this plan with its index row, carried by `scripts/carry-staged-artifacts.ts`.

Not touched: `scripts/route-artifacts.ts` and `scripts/lib/route-artifacts.ts`, which stay strict.

## Documentation Impact
The playbook change is the documentation: `review-core.md`, `phase-review.md`, audit module 25 and the `V-AUTO-03` row of `blackhole-vcodes.md`. No ADR, `ARCHITECTURE.md` or `DESIGN.md` change belongs to this issue; `V-AUTO-03` keeps its severity and its script.

## Task Breakdown
1. Add the section "Foreign, non-adopted PRs (`V-AUTO-03`)" to `review-core.md`. Ownership comes from the queue entry `forge-sync.ts` writes and the head branch, never from labels: a live `adopted` record means adopted; an own campaign branch means own-lane, even when the issue is held; `blocked` with an `another lane:` or `open PR:` note means foreign; anything else counts as own-lane. A skip is recorded in `verification_legs[]` with `mode: "reasoned"`.
   - **AC**: the playbook says whether `V-AUTO-03` applies to a non-adopted PR of another lane. Test: `scripts/review-docs-contract.test.ts`, "V-AUTO-03 is skipped for a foreign, non-adopted PR and unwaived for own and adopted PRs".
2. Wire the exception into both enforcement sites of audit module 25 (the vacuous-gate bullet and the route-promised artifact audit) and scope the checklist item of `phase-review.md` to own and adopted PRs, and name the exception in the `V-AUTO-03` row of `blackhole-vcodes.md`.
   - **AC**: the same test asserts the pointer in `phase-review.md` and at both sites of module 25.
3. Add the reviewer eval case `auto-03-foreign-non-adopted` (foreign, non-adopted PR with no route in the reviewing lane's queue) and its opposite `auto-03-own-lane-no-route` (own campaign branch, the issue is held because of another lane's leftover label, no route: must be blocked), and register the tags `vcode:V-AUTO-03#near-miss` and `vcode:V-AUTO-03#trigger`.
   - **AC**: both cases exist and their tags are registered. Test: `scripts/lib/e2e/coverage-inputs.test.ts`, "committed reviewer eval pairs tag both halves, so those units are covered and no longer baselined".
4. Refresh the eval fixture lock and rebuild the generated trees.
   - **AC**: no named test covers this step. The PR body reports `eval-lock.ts check`; `verify.ts` and the full test suite run in CI on the head.

## Acceptance Criteria Coverage

| Issue criterion | Proof in the PR |
|---|---|
| The reviewer playbook says whether `V-AUTO-03` applies to a PR of another lane that was not adopted | `scripts/review-docs-contract.test.ts`, "V-AUTO-03 is skipped for a foreign, non-adopted PR and unwaived for own and adopted PRs" |
| A reviewer test or eval case covers a foreign, non-adopted PR with no route in the reviewing lane's queue | Eval case `e2e/evals/reviewer/auto-03-foreign-non-adopted/` |

Limits of that coverage:
- The eval cases are graded by a model. The test suite checks their tags, not their verdicts, and the PR body records no run of them.
- The foreign case tells the reviewer that the PR is foreign and not adopted. The own-lane case makes the reviewer weigh the recorded hold against the head branch.
- No eval case covers an adopted PR or the fail-closed fallback; the contract test pins their wording.

## Execution Strategy
One pull request, already open. No schema, script or public API change. If a check fails on the head, fix it within the Touch-Paths above.

## Quality Gate Results
| Check | Result |
|---|---|
| `ac_mapping` | PASS |
| `critical_files_exist` | PASS |
| `mitigation_concrete` | PASS |
| `plan_over_budget` | ADVISORY: plan exceeds max_domains |
