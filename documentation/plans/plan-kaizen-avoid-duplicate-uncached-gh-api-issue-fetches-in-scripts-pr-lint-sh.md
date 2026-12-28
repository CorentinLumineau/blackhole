---
type: plan
summary: "[Kaizen] Avoid duplicate uncached gh api issue fetches in scripts/pr-lint.sh"
status: archived
outcome: implemented
review_trigger: "on issue-close #3301"
created: 2026-12-25
last_updated: 2026-12-25
issue: "#3301"
track: skip
route: {"task_type":"chore","plan_mode":"skip","security_review_required":false}
---

# Plan - Issue #3301

## Objective
Issue #3301 needs no implementation plan: its route is `plan_mode: skip` (`task_type: chore`), and it asks for `scripts/pr-lint.sh` to fetch the JSON of each linked issue once per run instead of twice.

## Touch-Paths
N/A — skip track makes no code changes.

## Why-no-plan
This record was written after the implementation, while the review was in progress; it is not a plan that preceded the code.

- **Implementation**: PR #3304, branch `antigravity/issue-3301`, head `be04c10c4a67fd70fdde9a05f6befd022b3f9563`. Another campaign lane wrote it and this review lane took it over.
- **What it does**: `scripts/pr-lint.sh` fetches the JSON of each linked issue once per run through a new helper, `fetch_issue_json`, keeps the JSON in a per-run temporary directory, and takes labels and title from it with `jq`. All temporary files of the script live under one directory removed by one `EXIT` trap.
- **Source file**: `scripts/pr-lint.sh`.
- **Specs**: `scripts/pr-lint.test.ts`.
- **Documentation**: `documentation/audits/hunt-perf-wave-3.md` and its row in `documentation/INDEX.md`.
- **API surface**: internal CI script only. No exported function, schema or config key changes; what `pr-lint` accepts, refuses and prints is meant to stay the same for every input the forge can return.

## Rollback
N/A — this record changes no code. The code change is carried by PR #3304.
