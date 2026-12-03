---
type: plan
summary: "Make the withLinkedWorktree worktree-add failure test deterministic by replacing .git with a dangling gitfile (#1812)"
status: archived
outcome: implemented
review_trigger: "on issue-close #1812"
created: 2026-12-03
last_updated: 2026-12-03
issue: 1812
---

# Plan - Issue #1812

## Objective

The `withLinkedWorktree` worktree-add failure test in `scripts/lib/test-fixtures.test.ts` is flaky
on macOS: it removes `.git` from the fixture repo, so git walks up to any enclosing repository
(macOS temp paths can sit under one) and `git worktree add` succeeds, running the callback that must
never run. Root cause: the fixture leaves the directory discoverable as part of a parent repo. Fix:
replace `.git` with a gitfile pointing at a nonexistent gitdir, which stops discovery at the fixture
directory and fails deterministically. Test-only change.

## Touch-Paths

- `scripts/lib/test-fixtures.test.ts`

## Task Steps

1. In the failure-fixture setup callback, after `fs.rmSync(.git)`, write `.git` as a file containing
   `gitdir: <mainRepo>/nonexistent-gitdir`.
2. Widen the expected error pattern to
   `/git worktree add.*(not a git repository|gitfile does not point to a valid repository)/s`.
3. No source change to `withLinkedWorktree`.

## Acceptance Criteria

- **AC1**: the failing-fixture `.git` is a regular file whose content starts with `gitdir:` and names a nonexistent path; verify by reading the diff of `scripts/lib/test-fixtures.test.ts`.
- **AC2**: the test rejects with a message matching the widened regex regardless of an enclosing repo; verify by the CI `Protocol Conformance` job (macOS and Linux) passing on the PR head.
- **AC3**: only `scripts/lib/test-fixtures.test.ts` changes in source; verify with `gh pr diff` file list (plus carried docs).

## Codebase Conventions

- Fixtures live in `scripts/lib/test-fixtures.ts`; tests use `bun:test` `describe`/`it` with `expect(...).toMatch`.
- Comments state the invariant once, with no issue numbers (V-DOC-05/06).
- Verification is CI only; no local suite runs.
