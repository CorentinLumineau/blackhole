---
type: plan
summary: "[Kaizen] regenerateRootDocIndex reads documentation/INDEX.md before realPathRefusal security gate, crashing on symlink-to-directory targets"
status: archived
outcome: implemented
review_trigger: "on issue-close #3844"
created: 2026-12-28
last_updated: 2026-12-28
issue: "#3844"
track: skip
route: {"task_type":"bugfix","plan_mode":"skip","security_review_required":true}
---

# Plan - Issue #3844

## Objective
Issue #3844 needs no implementation plan: its route is `plan_mode: skip` (`task_type: bugfix`). It asks for: [Kaizen] regenerateRootDocIndex reads documentation/INDEX.md before realPathRefusal security gate, crashing on symlink-to-directory targets.

## Touch-Paths
N/A — skip track makes no code changes.

## Why-no-plan
This record was written after the implementation, during the review; it is not a plan that preceded the code.

- **Implementation**: PR #3854, branch `antigravity/issue-3844`, head `dd08d7ae3971a0f62dda4d4a31626df1e82419ca`. Another campaign lane wrote the code.
- **What it does**: The pull request moves the `realPathRefusal` path check in `regenerateRootDocIndex` ahead of the read of `documentation/INDEX.md`, so a symlinked index that resolves to a disallowed location is refused without being read. A failed read of that file is now recorded as a skipped entry with index -1 instead of throwing. The carry command therefore completes and reports the carried paths in those cases, and the compiled copies under `.cursor/` and `plugins/` are updated to match.
- **Source files**: `scripts/lib/carry-writer.ts`.
- **Specs**: `scripts/lib/carry-writer.test.ts`. The added tests cover `documentation/INDEX.md` as a symlink to a directory outside the repository, as a symlink to a protected directory, and as a real directory, each expecting an index -1 skip and no carried path.
- **Documentation**: the diff changes no documentation page. The diff also carries 3 generated plugin copies.

## Rollback
N/A — this record changes no code. The code change is carried by PR #3854.
