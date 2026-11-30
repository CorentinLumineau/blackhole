---
issue: #612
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

# Plan - Issue #612

## Objective

Docs-only wording correction in `recovery-protocol.md` §10.2 — router `plan_mode: skip`; issue acceptance criteria are self-sufficient for implementer dispatch without a Quick/Standard task breakdown.

## Touch-Paths

N/A — skip track makes no code changes.

## Why-no-plan

Router classified `plan_mode: skip` (confidence 90) with `task_type: docs` on a single declared touch-path (`src/references/recovery-protocol.md`). The change is a narrow documentation-accuracy fix to one table row and its adjacent caveat in §10.2 — no API, schema, config, or multi-component design surface.

The issue body supplies everything an implementer needs without a separate plan contract:

1. **Three machine-verifiable ACs** — distinguish dropped-return recovery (structurally cannot work via rung 2) vs instructing a live worker (works); correct the rung-1-glob-failure caveat (no graceful fallback to rung 2 for recovery); attribute any counts to the specific operation they measure.
2. **Precise semantic correction** — the honest rule text and turn-8 session evidence table are already in the issue body.
3. **Explicit out-of-scope bounds** — recovery mechanism (#566), router status-enum drift (#611).

`execution_mode: docs-only` suppresses the failing-tests-first TDD mandate; `bun run build` after the edit propagates the source reference to generated dist trees. Reviewer applies skip-PR compensating control (no public API/schema surface) per `review-core.md` § Skip-PR compensating control.

## Rollback

N/A
