---
type: plan
summary: "[Kaizen] gitleaks-scan.sh: git-quoted paths bypass .gitleaksignore/.gitleaks.toml refusal"
status: archived
outcome: implemented
review_trigger: "on issue-close #3892"
created: 2026-12-28
last_updated: 2026-12-28
issue: "#3892"
track: skip
route: {"task_type":"bugfix","plan_mode":"skip","security_review_required":true}
---

# Plan - Issue #3892

## Objective
Issue #3892 needs no implementation plan: its route is `plan_mode: skip` (`task_type: bugfix`). It asks for: [Kaizen] gitleaks-scan.sh: git-quoted paths bypass .gitleaksignore/.gitleaks.toml refusal.

## Touch-Paths
N/A — skip track makes no code changes.

## Why-no-plan
This record was written after the implementation, during the review; it is not a plan that preceded the code.

- **Implementation**: PR #3898, branch `antigravity/issue-3892`, head `696f5429e5ab2c17f16af049e61ae2b23145b567`. Another campaign lane wrote the code.
- **What it does**: The pull request widens the filename pattern in check_names of scripts/gitleaks-scan.sh so that a .gitleaksignore or .gitleaks.toml path that git prints as a quoted C string is also refused with exit 1. Unquoted paths are matched as before. The three generated copies of the script are updated to match, and regression tests are added for quoted refusals and for lookalike names that must still pass.
- **Source files**: `scripts/gitleaks-scan.sh`.
- **Specs**: `scripts/gitleaks-scan.test.ts`. The tests cover refusal of three git-quoted allowlist paths (non-ASCII, backslash and double-quote directories) and non-refusal of five lookalike names, including the earlier docs/.gitleaksignore.bak case.
- **Documentation**: the diff changes no documentation page. The diff also carries 3 generated plugin copies.

## Rollback
N/A — this record changes no code. The code change is carried by PR #3898.
