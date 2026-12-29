---
type: plan
summary: "The Merge next list leaves out a dependency that landed outside the queue, by the queue's own rule for unmet dependencies"
status: archived
outcome: implemented
review_trigger: "on issue-close #3935"
created: 2026-12-28
last_updated: 2026-12-28
issue: "#3935"
track: quick
supersedes_adr: null
related: []
adopted_pr: null
---

# Plan - Issue #3935

## Objective
"Merge next" and its other readers name no blocker for a dependency that landed outside the queue.

## Root cause
`declared` in `scripts/lib/merge-next.ts` lists every `depends_on` number. The rule for a met one, `unmetDependencies`, reads `landed_deps`, but the merge order never asked it.

## Touch-Paths
- `scripts/lib/merge-next.ts`
- `scripts/lib/merge-next.test.ts`
- `scripts/lib/land/gates-local.ts`
- `src/references/status-page.md`

The shipped copies of these files follow the build.

## Documentation Impact
`src/references/status-page.md` § Merge next: which `depends_on` issue names no blocker.

## Approach
- `declared` takes the `depends_on` numbers from `unmetDependencies`, for each issue of a pull request on its own. `merge_after` numbers stay as they are.
- A number that is both a landed dependency and a `merge_after` still names the `merge_after` wait.
- The copy of the queue that `gates-local.ts` builds to get the same result goes away.

## Acceptance Criteria
- #3935.1: a `depends_on` number that is outside the queue and in `landed_deps` names no blocker - test: `scripts/lib/merge-next.test.ts::an issue outside the queue, %s`
- #3935.2: the same number without `landed_deps` still does, and so does a `merge_after` number outside the queue - test: `scripts/lib/merge-next.test.ts::an issue outside the queue, %s`, `scripts/lib/merge-next.test.ts::landed_deps counts for its own issue only when one PR closes several`
- #3935.3: the workaround in `scripts/lib/land/gates-local.ts` is removed - test: `scripts/lib/land/gates-local.test.ts`, whose row with `landed_deps: [3]` still passes the hold gate

## Task Breakdown
- [ ] **T1 Failing tests** - **AC**: the first row of the new table fails on the base commit.
- [ ] **T2 One rule** - **AC**: #3935.1 and #3935.2.
- [ ] **T3 Remove the workaround** - **AC**: #3935.3.
- [ ] **T4 Reference** - **AC**: `status-page.md` says which dependency names no blocker.

## Rollback
Revert the pull request. The land gate then waits for good on such a dependency, unless its workaround comes back too.

## Sprint Contract
Done when CI is green on the head and an independent review found no open blocker.
