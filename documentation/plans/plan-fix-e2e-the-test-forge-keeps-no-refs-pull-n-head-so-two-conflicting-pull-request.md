---
type: plan
summary: "The test forge keeps refs/pull/N/head on a local origin, as GitHub does"
status: archived
outcome: implemented
review_trigger: "on issue-close #3193"
created: 2026-12-24
last_updated: 2026-12-24
issue: "#3193"
track: quick
supersedes_adr: null
---

# Plan - Issue #3193

## Objective
The overlap gate sees two conflicting pull requests of a live end-to-end run.

## Touch-Paths
- `scripts/e2e-forge.ts`
- `scripts/lib/e2e/fake-forge.ts`
- `scripts/e2e-forge.test.ts`
- `documentation/reference/decision-log.md` (the decision records)

## Scope Amendments
- 2026-12-24 — widen — `e2e/scenarios/stacked-child-replay-after-parent-merges/golden/trace.json` — `stack-repair` can now read the parent pull request's head, so the recorded line about the tip changes.

## Documentation Impact
None: the comment of the context type states the rule.

## Root cause
GitHub writes `refs/pull/N/head` on the origin; the fake follows a branch in its own state only (`followHeads`). `open-pr-snapshot.ts` fetches the missing ref, falls back to the files endpoint, and gets an empty list that means "touches nothing".

- **Chosen**: where the fake follows a head, it also writes the ref to a local origin, for each open pull request. A closed or merged one is not followed, so its ref stays, as on GitHub.
- **Rejected**: answer `pulls/N/files` from the origin. The gate would get the files, but its conflict test needs the commits and would say "unknown".

## Task Breakdown
- [ ] **Spec first**: refs after a call, after a later push, after a merge and a deleted branch; a URL origin gets none; the snapshot code reads the files of two conflicting pull requests from the refs. — **AC**: they fail before the change.
- [ ] **Change**: a context function that writes the ref, called by `followHeads`. — **AC**: typecheck passes; no write to an origin that is not a local repository.
