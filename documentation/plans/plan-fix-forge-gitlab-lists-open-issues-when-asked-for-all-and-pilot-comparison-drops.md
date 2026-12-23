---
type: plan
summary: "fix(forge): GitLab lists open issues when asked for all, and pilot-comparison drops the failure reason"
status: archived
outcome: implemented
review_trigger: "on issue-close #2849"
created: 2026-12-23
last_updated: 2026-12-23
issue: "#2849"
track: quick
supersedes_adr: null
---

# Plan - Issue #2849

## Objective
On GitLab, asking for all issues returns closed ones too, and a forge that cannot be resolved is named in the pilot comparison's error.

## Root cause
- `issueList` in `scripts/lib/forge-adapter/gitlab.ts` adds no flag for `state: 'all'`, and `glab issue list` then lists open issues only. `prList` in the same file already passes `--all`.
- `scripts/pilot-comparison.ts` throws a field the resolve failure does not have; its message is in `detail`.

## Design decisions
- Mirror `prList`: add `--all` for `state: 'all'`. No state given keeps today's argument list, which is the open default.
- Throw the failure's `detail`.

## Touch-Paths
- `scripts/lib/forge-adapter/gitlab.ts`
- `scripts/lib/forge-adapter/gitlab.test.ts`
- `scripts/pilot-comparison.ts`
- `scripts/pilot-comparison.test.ts`

Plus all generated dist trees per `scripts/lib/build/targets.ts`.

## Issue acceptance criteria, red tests and mutations
No test calls a GitLab server.

| # | criterion | red test | mutation it must kill |
|---|---|---|---|
| 1 | `all` passes `--all`, open and closed keep their flags | `gitlab.test.ts`: capture the arguments for `all`, `open` and `closed`; each carries its own flag and neither of the other two | drop `--all`; add `--all` to every call |
| 2 | The reason is named | `pilot-comparison.test.ts`: `runForgeMode` with no adapter on a campaign whose forge cannot be resolved rejects with the resolver's detail text | throw the missing field again, or a fixed message |

## Task Breakdown
- [ ] **Failing tests**: rows 1 and 2. — **AC**: both fail today.
- [ ] **Fixes**: the flag and the field. — **AC**: both tests pass and the other tests of the two files pass unchanged.
- [ ] **Mutations**: apply each once and revert. — **AC**: each fails its named test.

## Execution Strategy & Stop Conditions
- If the existing GitLab tests depend on the missing flag, stop and report which.
- Run only the two test files locally, then read CI.
