---
issue: #596
plan_base_commit: 651ba7e
track: skip
execution_mode: docs-only
route:
  task_type: docs
  plan_mode: skip
  security_review_required: false
  docs_impact: true
  ui: false
---

# Plan - Issue #596

## Objective

Document the `V-BUILD-01` build → commit (source + regenerated output) → verify ordering for campaign workers. Router `plan_mode: skip`; issue acceptance criteria are self-sufficient for implementer dispatch without a Quick/Standard task breakdown.

## Touch-Paths

N/A — skip track makes no code changes.

## Why-no-plan

Router classified `plan_mode: skip` (confidence 92) with `task_type: docs` on two declared touch-paths (`src/references/phase-implement.md`, `src/agents/implementer.md`). The change is a documentation-gap fix — no API, schema, config, or multi-component design surface. `build.check.ts` behavior is explicitly out of scope (the check is correct; workers need ordering guidance before verify, not a code change).

The issue body supplies everything an implementer needs without a separate plan contract:

1. **Four machine-verifiable ACs** — state build-commit-verify ordering in `phase-implement.md` § Quality gate (pre-PR); name `V-BUILD-01` in `implementer.md` so grep finds the ordering; state guidance once and reference elsewhere (`V-DOC-05`, not duplicate prose across both files); leave `scripts/checks/build.check.ts` untouched.
2. **Precise semantic target** — required order is already spelled out in the issue: `bun run build` → commit source + regenerated dist trees together → `bun run verify`. Failure mode: staged-but-uncommitted build output makes `detectBuildOutputDrift` report dirty porcelain and `V-BUILD-01` reads as a false BLOCK.
3. **Campaign evidence** — two independent wave-4 docs-only workers (#569 PR #595, #583 PR #594) hit the same ordering mistake; base rate, not coincidence.

`execution_mode: docs-only` suppresses the failing-tests-first TDD mandate; after editing `src/`, run `bun run build` and commit regenerated dist trees with the source diff before `bun run verify` (the guidance this issue adds). Reviewer applies skip-PR compensating control (no public API/schema surface) per `review-core.md` § Skip-PR compensating control.

## Rollback

N/A
