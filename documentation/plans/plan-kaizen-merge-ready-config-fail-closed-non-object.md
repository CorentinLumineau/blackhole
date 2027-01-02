---
type: plan
summary: "[Kaizen] readMergeReadyField silently ignores non-object merge_ready config values instead of failing closed"
status: archived
outcome: implemented
review_trigger: "on issue-close #4023"
created: 2026-12-29
last_updated: 2026-12-29
issue: "#4023"
track: quick
supersedes_adr: null
related: []
adopted_pr: null
---

# Plan #4023 — Fail Closed on Non-Object `merge_ready` Config Values in `readMergeReadyField`

## Objective

Update `readMergeReadyField` in `scripts/lib/merge-gate/merge-ready-config.ts` so that after returning `undefined` for `merge === null || merge === undefined`, any non-object `merge_ready` value (array, string, number, boolean) throws `Error('config merge_ready must be an object')` instead of indexing the value as a record and silently falling back to empty/default settings across all `merge_ready.*` config readers. Add parameterized regression tests covering all exported readers in `scripts/lib/merge-gate/merge-ready-config.test.ts`.

## Touch-Paths

- `scripts/lib/merge-gate/merge-ready-config.ts`
- `scripts/lib/merge-gate/merge-ready-config.test.ts`
- `documentation/plans/plan-kaizen-merge-ready-config-fail-closed-non-object.md`
- `documentation/INDEX.md`
- Generated dist copies rebuilt via `bun run build` (`.cursor/scripts/`, `plugins/blackhole/scripts/`, `plugins/blackhole-claude/scripts/`)

## Documentation Impact

- `docs_governance.enabled` is `true`; carries this plan into `documentation/plans/` and regenerates `documentation/INDEX.md`.

## Verification

- `bun test scripts/lib/merge-gate/merge-ready-config.test.ts scripts/lib/merge-gate/ci-verdict.test.ts scripts/lib/doctor/repo-checks.test.ts`
- `bun run typecheck`
- `bun run build`
- `bun run scripts/generate-doc-index.ts --check`
