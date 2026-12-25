---
type: plan
summary: "fix(doctor): an unregistered key in the untracked local config blocks every campaign start (V-CONFIG-02)"
status: archived
outcome: implemented
review_trigger: "on issue-close #3306"
created: 2026-12-25
last_updated: 2026-12-25
issue: "#3306"
track: skip
route: {"task_type":"bugfix","plan_mode":"skip","security_review_required":false}
---

# Plan - Issue #3306

## Objective
Issue #3306 needs no implementation plan: its route is `plan_mode: skip` (`task_type: bugfix`), and it asks for an unregistered key in the untracked local `.blackhole/config.json` to be a warning that leaves doctor at exit 0, while a git-tracked config with such a key still fails `verify`.

## Touch-Paths
N/A — skip track makes no code changes.

## Why-no-plan
This record was written after the implementation, while the review was in progress; it is not a plan that preceded the code.

- **Implementation**: PR #3309, branch `antigravity/issue-3306`, head `082f20d4e17c82c7745ab3d36f948c3e11040795`. Another campaign lane wrote the code.
- **What it does**: `scripts/checks/config-registration.check.ts` asks git whether `.blackhole/config.json` is tracked. For an untracked file, unregistered keys pass `V-CONFIG-02` with a detail that names them; for a tracked file they still fail it. `scripts/doctor.ts` reads the `V-CONFIG-02` advisory line from the output of a successful `verify` run and reports it as a `WARN` row.
- **Source files**: `scripts/checks/config-registration.check.ts`, `scripts/doctor.ts`.
- **Specs**: `scripts/verify.config-registration.test.ts`, `scripts/doctor.test.ts`.
- **Documentation**: the diff changes no documentation page; it also carries the rebuilt plugin copies of the two scripts.
- **API surface**: `checkConfigRegistration` is now exported and takes optional parameters, and `isConfigTracked` and `parseVerifyWarnings` are new exports. No config key or schema changes.

## Rollback
N/A — this record changes no code. The code change is carried by PR #3309.
