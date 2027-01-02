---
type: plan
summary: "Make the implementer's docs-only gate apply on the signals review module 08 declares, and pin the two together in the audit-module check"
status: archived
outcome: implemented
review_trigger: "on issue-close #4147"
created: 2027-01-02
last_updated: 2027-01-02
issue: "#4147"
track: quick
---

# Plan - Issue #4147

## Objective
A worker on a pull request that review module 08 treats as docs-only works in `docs-only` mode and writes the Drift-Check Table.

Root cause: the implementer gate (`src/references/gates/06-execution-mode.md`) enters `docs-only` only on an `execution_mode` directive, while module 08 § Detection also reads the plan frontmatter and the route's `task_type`.

## Touch-Paths
- `src/references/gates/06-execution-mode.md`
- `src/references/phase-implement.md`
- `src/references/implementer-schemas.md`
- `scripts/lib/docs-only-signal-drift.ts`
- `scripts/lib/audit-module-triggers.ts`
- `scripts/checks/audit-modules.check.ts`
- `scripts/verify.audit-modules.test.ts`
- `fixtures/evals/fixtures.lock.json`
- generated mirrors from `bun run build`

Not touched: review module 08 and its predicate in `AUDIT_MODULE_TRIGGERS`.

## Documentation Impact
The `src/references/` files above are the affected documentation.

## Task Breakdown
1. Red first: add tests for `findDocsOnlySignalDrift` to `scripts/verify.audit-modules.test.ts`.
   **AC**: the file fails because the export does not exist.
2. Add `DOCS_ONLY_DECLARED_SIGNALS` to `scripts/lib/audit-module-triggers.ts`, the comparison to `scripts/lib/docs-only-signal-drift.ts` and leg G to `scripts/checks/audit-modules.check.ts`. State the two signals in the gate; they win over the mode the spawn prompt names.
   **AC**: the file passes, including the fixtures that remove a signal from the gate or from module 08.
   The gate reads each signal where the worker finds it even when the spawn prompt omits it: the plan file, and `route.task_type` in the campaign's `queue.json`.
   The added text is paid for inside the gate, so the implementer definition stays under the ceiling of `scripts/worker-context-size.test.ts`.
3. Align `phase-implement.md` and `implementer-schemas.md`, run `bun run build`, then `bun run eval:lock write`.
   **AC**: `bun run eval:lock check` reports the lock fresh, and `bun run typecheck` passes.
