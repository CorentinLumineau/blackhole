---
issue: 1805
type: plan
summary: "Widen the Windows portable test subset in verify.yml now that #1755 (PlatformAdapter) has merged"
status: archived
outcome: implemented
review_trigger: "on issue-close #1805"
created: 2026-12-03
last_updated: 2026-12-03
---

# Plan - Issue #1805

## Objective

Widen the Windows portable test subset in `.github/workflows/verify.yml` now that #1755 (PlatformAdapter, PR #1766) has merged, and replace the stale "until #1755 lands" comment with an accurate one. Implemented by PR #1834.

## Touch-Paths

- `.github/workflows/verify.yml`

## Codebase Conventions

- The Windows step (`if: runner.os == 'Windows'`) lists test files explicitly on one `bun test --timeout 60000` line; extend that line, do not add a new step.
- CI verifies; no local test run (ci-first-verification).
- No issue numbers beyond a short stable reference in workflow comments; the comment states the invariant (portable subset, widen as specs are ported).

## Task Steps

1. Replace the stale comment above the "Run test suite (Windows portable subset)" step with one stating Windows runs the specs PlatformAdapter (#1755) made OS-independent, to be widened as more are ported.
   - **AC**: `grep -n "until #1755" .github/workflows/verify.yml` returns no match.
2. Append to the Windows `bun test` file list: `scripts/lib/platform-adapter.test.ts`, `scripts/lib/fs.test.ts`, `scripts/lib/frontend-paths.test.ts`, `scripts/lib/campaign-status/keep-awake.test.ts`, `scripts/lib/forge-adapter/gt-stub-path.test.ts`.
   - **AC**: all five paths appear on the Windows step's `run:` line and each file exists on the branch; the Windows leg of Protocol Conformance is green on the pushed head.

## Out of scope

`ci-capacity-reader` and `pareto-score` specs are not added by the PR (review WARN V-PARETO-02); no new work planned here.
