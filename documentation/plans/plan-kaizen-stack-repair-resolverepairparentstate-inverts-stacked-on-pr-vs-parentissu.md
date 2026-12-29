---
type: plan
summary: "[Kaizen] stack-repair resolveRepairParentState inverts stacked_on_pr vs parentIssue.pr precedence"
status: archived
outcome: implemented
review_trigger: "on issue-close #4005"
created: 2026-12-29
last_updated: 2026-12-29
issue: "#4005"
track: quick
supersedes_adr: null
related: []
adopted_pr: null
---

# Plan #4005 — Restore `stacked_on_pr` Precedence in `resolveRepairParentState`

## Objective

Fix `resolveRepairParentState` in `scripts/lib/stack-repair/repair-cmd.ts` to resolve `parentPr` via `parentPrOf(issues, firstChildIssue, parentIssue)` instead of `issues[String(parentIssue)]?.pr ?? parentPrOf(...)`, matching `deriveParentTips` (`plan.ts`) and `resolveParentPrFromQueue` (`lifecycle-cmd.ts`) so `child.stacked_on_pr` takes precedence over `issues[parentIssue].pr` while preserving the fallback when `stacked_on_pr` is absent.

## Touch-Paths

- `scripts/lib/stack-repair/repair-cmd.ts`
- `scripts/lib/stack-repair/repair-cmd.test.ts`
- `documentation/INDEX.md`
- `documentation/plans/plan-kaizen-stack-repair-resolverepairparentstate-inverts-stacked-on-pr-vs-parentissue-p.md`
- Generated dist copies rebuilt via `bun run build` (`.cursor/scripts/`, `plugins/blackhole/scripts/`, `plugins/blackhole-claude/scripts/`)

## Documentation Impact

- `docs_governance.enabled` is `true`; stages this plan and carries it into `documentation/plans/` and `documentation/INDEX.md`.

## Verification

- `bun test scripts/lib/stack-repair/repair-cmd.test.ts`
- `bun run build`
- `bun run scripts/generate-doc-index.ts --check`
