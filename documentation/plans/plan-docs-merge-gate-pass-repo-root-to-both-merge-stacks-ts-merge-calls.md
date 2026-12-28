---
type: plan
summary: "docs(merge-gate): pass --repo-root to both merge-stacks.ts merge calls"
status: archived
outcome: implemented
review_trigger: "on issue-close #3977"
created: 2026-12-28
last_updated: 2026-12-28
issue: "#3977"
track: quick
supersedes_adr: null
related: ["#3929", "#3976"]
---

# Plan - Issue #3977

## Objective
The two `merge-stacks.ts merge` calls of the merge-gate playbook tell the script which repository to read.

## Touch-Paths
- `src/references/merge-gate.md`

The generated copies follow from `bun run build` and are committed with it.

## Documentation Impact
- `src/references/merge-gate.md` is itself the document.

## Critical Files
- `src/references/merge-gate.md`

## Codebase Conventions
- A playbook passes `--repo-root <abs>` to a script that reads the campaign's repository, as `phase-loop.md` does for the same call.

## Design Decisions
- **Complete the two calls; do not change the script.** `--repo-root` stays optional, because the current directory is right for a call from the repository itself.

## Acceptance Criteria
- [ ] AC1: both `merge-stacks.ts merge` calls of `src/references/merge-gate.md` name `--repo-root <abs>` - test: `scripts/checks/script-call-usage.check.test.ts`
- [ ] AC2: the generated copies match the source - test: `scripts/verify.build.test.ts`

## Task Breakdown
- [ ] **T1 Complete the calls** - add the option to the merge and the fold call, then rebuild. - **AC**: AC1, AC2.

## Quality Gate Results
| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | PASS (no schema change) |
| `ac_mapping` | PASS |
| `critical_files_exist` | PASS |
| `mitigation_concrete` | PASS |

## Sprint Contract
Done when the head is green in CI and an independent review found no open blocker.
