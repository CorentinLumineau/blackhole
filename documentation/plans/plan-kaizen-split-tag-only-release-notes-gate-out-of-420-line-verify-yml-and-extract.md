---
type: plan
summary: "[Kaizen] Split tag-only release-notes-gate out of 420-line verify.yml and extract duplicated build/verify steps"
status: archived
outcome: implemented
review_trigger: "on issue-close #3342"
created: 2026-12-25
last_updated: 2026-12-28
issue: "#3342"
track: skip
route: {"task_type":"refactor","plan_mode":"skip","security_review_required":false}
---

# Plan - Issue #3342

## Objective
Issue #3342 needs no implementation plan: its route is `plan_mode: skip` (`task_type: refactor`), and it asks for the tag-only `release-notes-gate` job to move out of `.github/workflows/verify.yml` into its own workflow, and for the build/verify steps duplicated between `verify` and `verify-macos` to move into a composite action.

## Touch-Paths
N/A — skip track makes no code changes.

## Why-no-plan
This record was written after the implementation; it is not a plan that preceded the code.

- **Implementation**: PR #3343, branch `claude/issue-3342`. This lane wrote the code.
- **What it does**: moves the `release-notes-gate` job to its own workflow, triggered on `v*` tag pushes; drops the tag trigger and the tag-exclusion guards from `verify.yml` and sets `cancel-in-progress: true`; replaces the build, verify, sync-check and `install:verify` steps of `verify` and `verify-macos` with the `build-and-verify` composite action.
- **Source files**: `.github/workflows/verify.yml`, `.github/workflows/release-notes-gate.yml` (new), `.github/actions/build-and-verify/action.yml` (new).
- **Specs**: `scripts/verify.plugin-validate-ci.test.ts` covers the new workflow's runner and triggers and the shared action's use and step order, and drops the tag-guard assertion on `verify-macos`. Its scans for script paths, `bun install --ignore-scripts` and SHA-pinned actions read the shared action as well as the workflows, and the test of the action pins its whole step list, so no cache, condition or other action can enter it unseen. `scripts/lib/test-ci.test.ts` holds the shared action out of the test shards.
- **Documentation**: one line of `documentation/decisions/ADR-063-zero-token-automatic-release-pipeline.md` now names the `release-notes-gate` workflow, and `documentation/architecture.md` names the action that holds the sync check; the diff changes no generated copy.
- **CI behaviour**: a `v*` tag push no longer triggers `verify.yml`; it triggers `release-notes-gate.yml`.

## Rollback
N/A — this record changes no code. The code change is carried by PR #3343.
