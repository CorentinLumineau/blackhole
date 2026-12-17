---
type: plan
summary: "Read pr-lint's V-E2E-01 base baseline at the checkout's merge-base instead of the base branch's live tip (issue #2575)"
status: archived
outcome: implemented
review_trigger: "on issue-close #2575"
created: 2026-12-17
last_updated: 2026-12-17
---

# Plan - Issue #2575

## Objective

Make pr-lint's V-E2E-01 baseline-growth check compare the checkout's `e2e/coverage-baseline.json` against the base baseline at the commit the checkout was built on, not the base branch's live tip.

Root cause: V-E2E-01 read the base baseline at `contents/...?ref=$base`, which resolves to the live branch tip, while the head side is the checkout, fixed at event time. A checkout that predates a baseline shrink on main (a re-run reuses the event's merge commit) is blamed for entries it never added. Seen on #2574: 17 `baseline grew` lines, exactly the entries #2565 removed from main.

Fix: in `scripts/pr-lint.sh`, read the base baseline at `git merge-base HEAD origin/<base>`, falling back to the branch name when `origin/<base>` does not resolve (today's behaviour). The 404, error and empty-body semantics are unchanged.

Alternatives considered:
- Diff the baseline file head vs merge-base: equivalent here, but needs a second read path and changes the error messages.
- Skip the check when the PR does not touch the baseline: rejected, it would also skip a real growth caused by a code change that uncovers units without editing the file.

## Touch-Paths
- `scripts/pr-lint.sh`
- `scripts/pr-lint.test.ts`

## Documentation Impact
None — internal lint script behaviour fix; no documented behaviour or companion doc changes.

## Task Steps
1. In `scripts/pr-lint.sh`, resolve `baseline_ref=$(git merge-base HEAD "origin/$base" 2>/dev/null || printf '%s' "$base")` and use it as the `?ref=` of the base baseline read.
2. In `scripts/pr-lint.test.ts`, add two tests on a fixture history (`GIT_DIR`) where main has moved past the PR's fork point: the read uses the fork commit; with no remote-tracking base, the read uses the branch name. The fake `gh` logs its calls and takes the base ref from `FAKE_BASE_REF`.

## Acceptance Criteria
1. **AC**: V-E2E-01 reads the base baseline at the merge-base SHA of the checkout and `origin/<base>`, pinned by a test that fails before the fix (`ref=main`).
2. **AC**: when `origin/<base>` does not resolve, the read uses the branch name, pinned by a test.
3. **AC**: the existing V-E2E-01 cases (grew, held, 404, non-404 failure, empty body) still pass in `scripts/pr-lint.test.ts`.

## Verification
CI on the PR (ci-first-verification); no local full suite.
