---
type: plan
summary: "Resolve the merge conflict on PR #2067 by one rebase onto main and regenerating documentation/INDEX.md"
status: archived
outcome: implemented
review_trigger: "on issue-close #2104"
created: 2026-12-09
last_updated: 2026-12-09
---

# Plan - Issue #2104

## Objective
Rebase PR #2067 (branch `antigravity/issue-2065`) onto `origin/main` once; the only expected conflict is the generated `documentation/INDEX.md`, resolved by regeneration. Scope stays the PR's own three files.

## Touch-Paths
- `documentation/INDEX.md`
- `scripts/campaign-status.test.ts`
- `documentation/plans/plan-fix-tests-isolate-antigravity-and-host-usage-env-in-campaign-status-test-ts-herm.md`

## Task Steps
1. Record the PR head in a PR comment, rebase once, regenerate the index with `scripts/generate-doc-index.ts --write`.
2. Push once with lease, re-run failed jobs only; merge via `scripts/merge-pr.sh`.
